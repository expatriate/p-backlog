import { describe, expect, it } from "vitest";
import { NBSP } from "../../core/i18n/plural";
import { formatFormulaShare } from "./effect-format";

describe("итог формулы шума", () => {
  it("без оценки ожидающих — знак равенства", () => {
    expect(formatFormulaShare(0.22, "exact")).toBe(`=${NBSP}22%`);
  });

  it("с оценкой ожидающих — приблизительно", () => {
    expect(formatFormulaShare(0.22, "estimated")).toBe(`≈${NBSP}22%`);
  });
});
