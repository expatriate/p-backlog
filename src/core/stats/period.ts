export type Span = { contains: (moment: number) => boolean };

export type Period = Span & { from: number; to: number };

export function period(from: number, to: number): Period {
  return { from, to, contains: (moment) => moment >= from && moment <= to };
}

export function trailingSpan(to: number, lengthMs: number): Period {
  const after = to - lengthMs;
  return { from: after, to, contains: (moment) => moment > after && moment <= to };
}

export function dayStart(now: Date, daysAgo: number): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
}

export function consecutivePeriods(now: Date, count: number, startOf: (now: Date, ago: number) => number): Period[] {
  const starts = Array.from({ length: count }, (_, index) => startOf(now, count - 1 - index));
  return starts.map((from, index) => {
    const next = starts[index + 1];
    return period(from, next === undefined ? now.getTime() : next - 1);
  });
}
