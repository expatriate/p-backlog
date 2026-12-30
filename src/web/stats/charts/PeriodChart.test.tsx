import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccuracyPeriod } from "../../../core/api/contract";
import { NBSP } from "../../../core/i18n/plural";
import { TestMessagesProvider } from "../../testing/messages-provider";
import { AccuracyChart } from "../AccuracyChart";
import { PeriodChart } from "./PeriodChart";
import type { SeriesEntry } from "./series";

type Row = { start: string; created: number; open: number };

const ROWS: Row[] = [
  { start: "2026-09-14", created: 3, open: 4_000 },
  { start: "2026-09-21", created: 5, open: 8_000 },
];

const formatCount = (value: number) => String(value);

const CREATED: SeriesEntry<Row> = { key: "created", label: "создано", shape: "bar", color: "var(--chart-bar-neutral)", format: formatCount };
const OPEN: SeriesEntry<Row> = { key: "open", label: "открыто", shape: "line", color: "var(--chart-line-bright)", axis: "right", format: formatCount };

function renderChart(series: SeriesEntry<Row>[]) {
  return render(
    <TestMessagesProvider>
      <PeriodChart name="Долг" summary="сводка" grain="week" data={ROWS} series={series} />
    </TestMessagesProvider>,
  );
}

function axisLabels(chart: HTMLElement, side: "left" | "right") {
  const middle = Number(chart.getAttribute("width")) / 2;
  return [...chart.querySelectorAll("text")].filter((tick) => (side === "right" ? Number(tick.getAttribute("x")) > middle : Number(tick.getAttribute("x")) < middle)).map((tick) => tick.textContent);
}

beforeEach(() => {
  vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 220));
});

describe("серии графика по периодам", () => {
  it("линейная серия рисуется рядом со столбцами", () => {
    renderChart([CREATED, OPEN]);

    const chart = screen.getByRole("application");
    expect(chart.querySelector('path[stroke="var(--chart-line-bright)"][d]')).not.toBeNull();
    expect(chart.querySelectorAll('path[fill="var(--chart-bar-neutral)"][d]')).toHaveLength(ROWS.length);
  });
});

describe("шаги по графику с клавиатуры", () => {
  it("стрелка вправо озвучивает период и значения его серий через живую область", async () => {
    renderChart([CREATED, OPEN]);
    const status = screen.getByRole("status");
    const chart = screen.getByRole("application", { name: /Долг/ });
    chart.focus();

    fireEvent.keyDown(chart, { key: "ArrowRight" });

    await waitFor(() => {
      expect(status.textContent).toBe("неделя с 21 сент.: создано 5, открыто 8000");
    });
  });
});

describe("оси значений графика", () => {
  it("ось «решено» точности подписана компактно, как оси остальных счётчиков", () => {
    const periods: AccuracyPeriod[] = [{ start: "2026-09-14", decided: 1200, precision: 0.5 }];

    render(
      <TestMessagesProvider>
        <AccuracyChart periods={periods} grain="week" />
      </TestMessagesProvider>,
    );

    expect(axisLabels(screen.getByRole("application"), "left")).toContain(`1,2${NBSP}тыс.`);
  });

  it("серия справа без настроек правой оси рисует видимую правую ось с компактными подписями", () => {
    renderChart([CREATED, OPEN]);

    expect(axisLabels(screen.getByRole("application"), "right")).toContain(`8${NBSP}тыс.`);
  });

  it("у графика с двумя осями есть сетка внутри области, а не только верхняя и нижняя граница", () => {
    renderChart([CREATED, OPEN]);

    const lines = [...screen.getByRole("application").querySelectorAll("line")];
    const horizontal = lines.filter((line) => line.getAttribute("y1") === line.getAttribute("y2") && line.getAttribute("x1") !== line.getAttribute("x2"));
    expect(new Set(horizontal.map((line) => line.getAttribute("y1"))).size).toBeGreaterThan(2);
  });
});
