// Shared date parsing + display formatting for the whole dashboard.
// Parsing mirrors frontend/app/dashboard/page.tsx's parseDate (same tolerant
// handling of Excel serial numbers, D-M-YYYY / DD/MM/YYYY / DD-MM-YY, and
// manual-entry typos like stray spaces or doubled separators around the
// date parts). Display output is always DD/MM/YYYY.

const PLACEHOLDERS = new Set(["—", "placeholder"]);

/**
 * Parses a raw sheet date value (string, Excel serial number, or Date) into
 * a local Date, or null if it can't be resolved. Not exported for filtering
 * logic elsewhere — this exists to back formatDate's display output.
 */
function parseDate(dateVal: unknown): Date | null {
  if (dateVal instanceof Date) {
    return isNaN(dateVal.getTime()) ? null : dateVal;
  }
  if (!dateVal) return null;
  const dateStr = String(dateVal).trim();
  if (!dateStr || PLACEHOLDERS.has(dateStr.toLowerCase())) return null;

  // Handle Excel/Sheets serial numbers (e.g. 46216)
  const numVal = Number(dateStr);
  if (!isNaN(numVal) && numVal >= 30000 && numVal <= 65000) {
    const utcDate = new Date((numVal - 25569) * 86400 * 1000);
    return new Date(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
  }

  // Normalize manual-entry typos around the date separators before splitting:
  // stray spaces next to a separator (e.g. "21- 09-2026") and doubled
  // separators (e.g. "14//07/26").
  const normalizedStr = dateStr
    .replace(/\s*([-/.])\s*/g, "$1")
    .replace(/([-/.])\1+/g, "$1");

  const datePart = normalizedStr.split(/[T\s]/)[0];
  const parts = datePart.split(/[-/.]/);
  if (parts.length === 3) {
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);

    if (!isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      // YYYY-MM-DD
      if (parts[0].length === 4) {
        return new Date(p0, p1 - 1, p2);
      }
      // DD-MM-YYYY or DD/MM/YYYY
      if (parts[2].length === 4) {
        if (p0 <= 12 && p1 > 12) {
          return new Date(p2, p0 - 1, p1);
        }
        return new Date(p2, p1 - 1, p0);
      }
      // DD-MM-YY or DD/MM/YY -> assume 20YY
      if (parts[2].length === 2) {
        const yr = 2000 + p2;
        if (p0 <= 12 && p1 > 12) {
          return new Date(yr, p0 - 1, p1);
        }
        return new Date(yr, p1 - 1, p0);
      }
    }
  }

  const parsed = Date.parse(normalizedStr);
  return isNaN(parsed) ? null : new Date(parsed);
}

/**
 * Formats any raw sheet date value (string, Excel serial number, or Date)
 * as DD/MM/YYYY for display. Returns "—" for empty/placeholder values, and
 * the original raw string unchanged if it's genuinely unparseable — never
 * "Invalid Date", and never silently hidden.
 */
export function formatDate(raw: unknown): string {
  if (raw === null || raw === undefined) return "—";
  if (raw instanceof Date) {
    const parsed = parseDate(raw);
    if (!parsed) return "—";
    return toDDMMYYYY(parsed);
  }

  const str = String(raw).trim();
  if (!str || PLACEHOLDERS.has(str.toLowerCase())) return "—";

  const parsed = parseDate(str);
  if (!parsed) return str;
  return toDDMMYYYY(parsed);
}

function toDDMMYYYY(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
