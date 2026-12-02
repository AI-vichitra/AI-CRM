/**
 * What a lead's conversation notes are filed under. Row numbers change when rows are inserted or sorted,
 * and different tabs reuse them, so a row number only identifies a lead that has no company.
 */
export function notesKey(lead: Record<string, any>): string {
  const company = [lead["Company"], lead["Company/Brand Name"], lead["Company Name"]]
    .map((name) => String(name ?? "").trim())
    .find(Boolean);
  return company || `${lead._sheet_tab ?? ""}:${lead._row_num}`;
}
