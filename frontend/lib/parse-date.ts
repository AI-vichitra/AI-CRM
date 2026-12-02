// Helper to parse dates like DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD
export const parseDate = (dateVal: any): Date | null => {
  if (!dateVal) return null;
  const dateStr = String(dateVal).trim();
  if (!dateStr || dateStr === "—" || dateStr.toLowerCase() === "placeholder") return null;

  // Handle Excel/Sheets serial numbers (e.g. 46216)
  const numVal = Number(dateStr);
  if (!isNaN(numVal) && numVal >= 30000 && numVal <= 65000) {
    const utcDate = new Date((numVal - 25569) * 86400 * 1000);
    return new Date(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate());
  }

  // Typing mistakes seen in the live sheet: stray spaces next to a separator ("21- 09-2026") and
  // doubled separators ("14//07/26"). From main's 2a48629, which had its own copy of this parser.
  const normalizedStr = dateStr
    .replace(/\s*([-/.])\s*/g, "$1")
    .replace(/([-/.])\1+/g, "$1");

  const datePart = normalizedStr.split(/\s+/)[0];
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
      // DD-MM-YY or DD/MM/YY
      if (parts[2].length === 2) {
        const yr = p2 < 50 ? 2000 + p2 : 1900 + p2;
        if (p0 <= 12 && p1 > 12) {
          return new Date(yr, p0 - 1, p1);
        }
        return new Date(yr, p1 - 1, p0);
      }
    }
  }

  const parsed = Date.parse(normalizedStr);
  return isNaN(parsed) ? null : new Date(parsed);
};
