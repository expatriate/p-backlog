import { formatWhole } from "../../core/i18n/format";
import type { Language } from "../../core/i18n/language";
import type { EffectPeriod } from "../../core/api/contract";
import { formatShare } from "../../core/stats/format";
import { approx, exactly } from "./value-format";
import { NO_VALUE } from "../labels";

type DeferredLines = Pick<EffectPeriod, "deferredLines" | "deferredTestLines">;

export type LinePrecision = "exact" | "estimated";

export function linePrecision({ estimatedLines }: Pick<EffectPeriod, "estimatedLines">): LinePrecision {
  return estimatedLines !== null && estimatedLines > 0 ? "estimated" : "exact";
}

export function formatLines(language: Language, lines: number, precision: LinePrecision): string {
  return markEstimated(formatWhole(language, lines), precision);
}

export function formatEstimate(language: Language, estimatedLines: number): string {
  return formatLines(language, estimatedLines, linePrecision({ estimatedLines }));
}

export function deferredCodeLines({ deferredLines, deferredTestLines }: DeferredLines): number {
  return deferredLines - deferredTestLines;
}

export function formatNoiseShare(noiseShare: number | null, precision: LinePrecision): string {
  return noiseShare === null ? NO_VALUE : markEstimated(formatShare(noiseShare), precision);
}

export function formatFormulaShare(noiseShare: number, precision: LinePrecision): string {
  const share = formatShare(noiseShare);
  return precision === "estimated" ? approx(share) : exactly(share);
}

function markEstimated(text: string, precision: LinePrecision): string {
  return precision === "estimated" ? approx(text) : text;
}
