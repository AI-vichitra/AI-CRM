"""In-memory stand-in for the Google Sheets v4 client. It replaces only the network boundary."""
import re
from datetime import datetime

from googleapiclient.errors import HttpError
from httplib2 import Response


class Formula:
    """
    A formula cell. Sheets returns `shown` for FORMATTED_VALUE reads. If the formula uses other cells
    in its row, `shown` can be a function of the row, because Sheets recalculates it when they change.
    """

    def __init__(self, formula, shown):
        self.formula = formula
        self._shown = shown

    def shown(self, row):
        return self._shown(row) if callable(self._shown) else self._shown

    def __eq__(self, other):
        return isinstance(other, Formula) and other.formula == self.formula

    def __repr__(self):
        return f"Formula({self.formula!r})"


def http_error(status, message):
    body = '{"error": {"code": %d, "message": "%s"}}' % (status, message)
    return HttpError(Response({"status": str(status)}), body.encode())


class _Request:
    def __init__(self, run):
        self.execute = run


def _column_number(letters):
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - 64
    return number


class FakeSheets:
    def __init__(self, tabs, hidden=None, read_only=False, date_format=None, max_columns=None):
        self.tabs = {title: [list(row) for row in rows] for title, rows in tabs.items()}
        self.hidden = hidden or {}  # {tab title: {1-based row numbers}}
        self.read_only = read_only
        self.date_format = date_format  # How date cells look. Sheets recognises YYYY-MM-DD when it's typed in.
        self.max_columns = max_columns  # How many columns each tab has. Sheets refuses to write outside them.
        self.read_error = None  # An exception for reads to raise, such as http_error(503, "Try again")
        self.on_read = lambda tab: None  # Called before a tab's cells are read, so a test can change them or fail
        # Called with the tab (None for the tab list) once a read's reply is ready, while it's on its way to the app.
        # A test can wait here, like a slow network, or change the sheet after the reply was made.
        self.on_reply = lambda tab: None
        self.reads = []  # Every read request, which Google counts against the account's 60 reads a minute
        self.write_error = None
        self.after_write = None  # Called once after a write request: someone else's change in the same sheet

    def row(self, tab, number):
        """The stored cells of a 1-based row, without trailing blanks."""
        cells = list(self.tabs[tab][number - 1])
        while cells and cells[-1] == "":
            cells.pop()
        return cells

    def record(self, tab, number):
        """A row as {heading: stored value}."""
        headings = self.tabs[tab][0]
        cells = self.tabs[tab][number - 1]
        return {h: cells[i] if i < len(cells) else "" for i, h in enumerate(headings)}

    # --- client surface used by the app ---
    def spreadsheets(self):
        return self

    def values(self):
        return _Values(self)

    def get(self, spreadsheetId=None, ranges=None, fields=None):
        """Each tab in `ranges`, or every tab. Sheets only sends what `fields` asks for, such as hidden rows."""
        def run():
            self.reads.append(fields or "spreadsheet")
            self._require_read()
            titles = [self._parse(ranges[0])[0]] if ranges else list(self.tabs)
            reply = {"sheets": [self._sheet(title, fields) for title in titles]}
            self.on_reply(None)
            return reply
        return _Request(run)

    def _sheet(self, title, fields):
        sheet = {}
        if not fields or "properties" in fields:
            sheet["properties"] = {"title": title, "sheetId": list(self.tabs).index(title)}
        if fields and "rowMetadata" in fields:
            hidden = self.hidden.get(title, set())
            metadata = [{"hiddenByUser": True} if i + 1 in hidden else {} for i in range(len(self.tabs[title]))]
            sheet["data"] = [{"rowMetadata": metadata}]
        return sheet

    def batchUpdate(self, spreadsheetId=None, body=None):
        def run():
            self._require_write()
            for request in body["requests"]:
                target = request["deleteDimension"]["range"]
                title = list(self.tabs)[target["sheetId"]]
                del self.tabs[title][target["startIndex"]:target["endIndex"]]
            self._finish_write()
            return {}
        return _Request(run)

    # --- internals ---
    def _require_read(self):
        if self.read_error:
            raise self.read_error

    def _require_write(self):
        if self.write_error:
            raise self.write_error
        if self.read_only:
            raise http_error(403, "The caller does not have permission")

    def _finish_write(self):
        after_write, self.after_write = self.after_write, None
        if after_write:
            after_write()

    def _entered(self, value):
        """What Sheets stores for a USER_ENTERED value."""
        if self.date_format and re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(value)):
            return datetime.strptime(value, "%Y-%m-%d").strftime(self.date_format)
        return value

    def _parse(self, a1):
        title, _, cells = a1.rpartition("!") if "!" in a1 else (a1, "", "")
        title = title.strip("'")
        if title not in self.tabs:
            raise http_error(400, f"Unable to parse range: {a1}")
        return title, cells

    def _first_cell(self, a1, values):
        title, cells = self._parse(a1)
        match = re.fullmatch(r"([A-Z]+)(\d+)(?::[A-Z]+\d+)?", cells)
        if not match:
            raise http_error(400, f"Unable to parse range: {a1}")
        first_column, first_row = _column_number(match.group(1)), int(match.group(2))
        last_column = first_column + max(len(new_cells) for new_cells in values) - 1
        if self.max_columns and last_column > self.max_columns:
            raise http_error(400, f"Range ({a1}) exceeds grid limits. Max columns: {self.max_columns}")
        return title, first_column, first_row

    def _write(self, a1, values):
        title, first_column, first_row = self._first_cell(a1, values)
        rows = self.tabs[title]
        for row_offset, new_cells in enumerate(values):
            while len(rows) < first_row + row_offset:
                rows.append([])
            row = rows[first_row + row_offset - 1]
            for column_offset, value in enumerate(new_cells):
                if value is None:  # Sheets skips null cells.
                    continue
                column = first_column + column_offset - 1
                while len(row) <= column:
                    row.append("")
                row[column] = self._entered(value)

    def _response(self, a1, body):
        """The reply to one written range. Sheets only adds the cells when the request asks for them."""
        reply = {"updatedRange": a1}
        if body.get("includeValuesInResponse"):
            render = body.get("responseValueRenderOption", "FORMATTED_VALUE")
            read = _Values(self).get(range=a1, valueRenderOption=render, is_request=False)
            reply["updatedData"] = read.execute()
        return reply


class _Values:
    def __init__(self, sheets):
        self.sheets = sheets

    def get(self, spreadsheetId=None, range=None, valueRenderOption="FORMATTED_VALUE", is_request=True):
        """`is_request` is False for the cells a write's reply includes, which isn't a read request."""
        a1 = range

        def run():
            if is_request:
                self.sheets.reads.append(a1)
            self.sheets._require_read()
            title, cells = self.sheets._parse(a1)
            self.sheets.on_read(title)
            if re.fullmatch(r"[A-Z]+\d+", cells):
                cells = f"{cells}:{cells}"
            match = re.fullmatch(r"([A-Z]+)(\d*):([A-Z]+)(\d*)", cells) if cells else None
            if cells and not match:
                raise http_error(400, f"Unable to parse range: {a1}")
            rows = self.sheets.tabs[title]
            if match:
                first_row = int(match.group(2) or 1)
                last_row = int(match.group(4) or len(rows))
                first_column, last_column = _column_number(match.group(1)), _column_number(match.group(3))
                rows = rows[first_row - 1:last_row]
            else:
                first_column, last_column = 1, None
            result = []
            for row in rows:
                if valueRenderOption == "FORMULA":
                    shown = [c.formula if isinstance(c, Formula) else c for c in row]
                else:
                    shown = [c.shown(row) if isinstance(c, Formula) else str(c) for c in row]
                shown = shown[first_column - 1:last_column]
                while shown and shown[-1] == "":
                    shown.pop()
                result.append(shown)
            while result and not result[-1]:
                result.pop()
            if is_request:
                self.sheets.on_reply(title)
            return {"range": a1, "values": result} if result else {"range": a1}
        return _Request(run)

    def update(self, spreadsheetId=None, range=None, valueInputOption=None, body=None,
               includeValuesInResponse=False, responseValueRenderOption="FORMATTED_VALUE"):
        a1 = range

        def run():
            self.sheets._require_write()
            self.sheets._write(a1, body["values"])
            reply = self.sheets._response(a1, {
                "includeValuesInResponse": includeValuesInResponse,
                "responseValueRenderOption": responseValueRenderOption,
            })
            self.sheets._finish_write()
            return reply
        return _Request(run)

    def batchUpdate(self, spreadsheetId=None, body=None):
        def run():
            self.sheets._require_write()
            # One bad range stops the whole batch, so check them all before writing any.
            for item in body["data"]:
                self.sheets._first_cell(item["range"], item["values"])
            for item in body["data"]:
                self.sheets._write(item["range"], item["values"])
            replies = [self.sheets._response(item["range"], body) for item in body["data"]]
            self.sheets._finish_write()
            return {"responses": replies}
        return _Request(run)
