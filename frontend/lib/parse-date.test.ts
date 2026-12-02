import { describe, expect, it } from "vitest";
import { parseDate } from "./parse-date";

const day = (d: Date | null) => d && [d.getFullYear(), d.getMonth() + 1, d.getDate()];

describe("parseDate", () => {
  // Typing mistakes seen in the live sheet (from main's 2a48629, which had its own copy of this parser)
  it.each([
    ["21- 09-2026", [2026, 9, 21]],
    ["21 -09- 2026", [2026, 9, 21]],
    ["14//07/26", [2026, 7, 14]],
    ["05--12--2026", [2026, 12, 5]],
  ])("reads %s despite stray spaces or doubled separators", (raw, expected) => {
    expect(day(parseDate(raw))).toEqual(expected);
  });

  it("still reads ordinary dates", () => {
    expect(day(parseDate("05-12-2026"))).toEqual([2026, 12, 5]);
    expect(day(parseDate("2026-12-05"))).toEqual([2026, 12, 5]);
    expect(parseDate("")).toBeNull();
  });
});
