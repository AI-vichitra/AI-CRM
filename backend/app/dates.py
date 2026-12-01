import datetime
import re
from typing import Any, Optional

# 24-hour times, or 12-hour times with AM or PM
_TIME = r"(([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?Z?|(0?[1-9]|1[0-2]):[0-5]\d(:[0-5]\d)?\s*[AaPp][Mm])"

_MONTH_NAME_FORMATS = ("%d %b %Y", "%d %B %Y", "%d %b %y", "%d %B %y", "%b %d %Y", "%B %d %Y")

def parse_date(value: Any) -> Optional[datetime.date]:
    """Reads a date, with or without a time. Returns None if there's anything else, because that could be a note."""
    text = re.sub(rf"[T\s]+{_TIME}$", "", str(value or "").strip())
    if text.isdigit():
        if 30000 <= int(text) <= 65000:  # How Sheets stores dates: days since 30 December 1899
            return datetime.date(1899, 12, 30) + datetime.timedelta(days=int(text))
        return None

    numbers = re.fullmatch(r"(\d+)[-/.](\d+)[-/.](\d+)", text)
    if not numbers:
        words = re.sub(r"[\s,./-]+", " ", text)
        for date_format in _MONTH_NAME_FORMATS:
            try:
                return datetime.datetime.strptime(words, date_format).date()
            except ValueError:
                continue
        return None

    first, second, third = numbers.groups()
    if len(first) == 4:
        year, month, day = int(first), int(second), int(third)
    elif len(third) in (2, 4):
        day, month, year = int(first), int(second), int(third)
        if len(third) == 2:
            year += 2000 if year < 50 else 1900
        if day <= 12 < month:
            day, month = month, day
    else:
        return None
    try:
        return datetime.date(year, month, day)
    except ValueError:
        return None

def parse_date_before_text(value: Any) -> Optional[datetime.date]:
    """Reads a date, even if there's other text after it."""
    # Emails only need the day. Saving must use parse_date, because losing the text would lose someone's note.
    text = str(value or "").strip()
    return parse_date(text) or parse_date(re.sub(r"\s.*", "", text, flags=re.DOTALL))
