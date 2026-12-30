import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { SweepReport } from "../core/store/sweep";
import { serverRu } from "./messages.ru";
import { startSweeper } from "./sweeper";

const EMPTY_REPORT: SweepReport = { closedEpics: [], reopenedEpics: [], blockingFiles: [], deleted: [], conflicts: [], invalid: [] };

const inRussian = async () => serverRu;

function useFakeClock() {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
}

describe("startSweeper", () => {
  it("проходит сразу и затем по интервалу, пишет итог в лог, после остановки не запускается", async () => {
    useFakeClock();
    const reports: SweepReport[] = [
      { ...EMPTY_REPORT, deleted: ["SPA-1", "SPA-4"] },
      { ...EMPTY_REPORT, conflicts: ["SPA-2"] },
      { ...EMPTY_REPORT, deleted: ["SPA-5"] },
    ];
    const lines: string[] = [];
    const stop = startSweeper({ maintain: async () => reports.shift() ?? EMPTY_REPORT, intervalMs: 1000, log: (line) => lines.push(line), warn: vi.fn(), messages: inRussian });
    await vi.advanceTimersByTimeAsync(0);
    expect(lines).toEqual(["Удалены закрытые задачи: SPA-1, SPA-4"]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(lines.at(-1)).toBe("Задачи менялись во время прохода, повторю при следующем: SPA-2");
    await stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines).toHaveLength(2);
  });

  it("пока проход не закончился, следующий не запускается и stop ждёт итог", async () => {
    useFakeClock();
    const pending = Promise.withResolvers<SweepReport>();
    const lines: string[] = [];
    const stop = startSweeper({ maintain: () => pending.promise, intervalMs: 1000, log: (line) => lines.push(line), warn: vi.fn(), messages: inRussian });
    await vi.advanceTimersByTimeAsync(2500);
    const stopped = stop().then(() => lines.push("остановлен"));
    await vi.advanceTimersByTimeAsync(0);
    pending.resolve({ ...EMPTY_REPORT, deleted: ["SPA-4"] });
    await stopped;

    expect(lines).toEqual(["Удалены закрытые задачи: SPA-4", "остановлен"]);
  });

  it("ошибка прохода попадает в лог и не останавливает следующие", async () => {
    useFakeClock();
    const sweep = vi
      .fn()
      .mockRejectedValueOnce(new Error("EACCES"))
      .mockResolvedValue({ ...EMPTY_REPORT, deleted: ["SPA-1"] });
    const lines: string[] = [];
    const record = (line: string) => lines.push(line);

    const stop = startSweeper({ maintain: sweep, intervalMs: 1000, log: record, warn: record, messages: inRussian });
    await vi.advanceTimersByTimeAsync(1000);
    await stop();

    expect(lines).toEqual(["EACCES", "Удалены закрытые задачи: SPA-1"]);
  });

  it("сбой чтения сообщений не роняет сервер, причина попадает в лог", async () => {
    useFakeClock();
    const warnings: string[] = [];
    const stop = startSweeper({ maintain: async () => EMPTY_REPORT, intervalMs: 1000, log: vi.fn(), warn: (line) => warnings.push(line), messages: () => Promise.reject(new Error("EACCES")) });
    await stop();
    expect(warnings).toEqual(["EACCES"]);
  });

  it("каждая непустая часть итога — отдельной строкой лога", async () => {
    useFakeClock();
    const report: SweepReport = {
      closedEpics: ["SPA-7", "SPA-8"],
      reopenedEpics: ["SPA-6"],
      blockingFiles: ["/backlog/notes/project.md", "/backlog/spa/SPA-9.md"],
      deleted: ["SPA-1"],
      conflicts: ["SPA-2", "SPA-3"],
      invalid: [
        { id: "SPA-4", errors: ["задача не может блокировать саму себя", "reason задаётся только вместе с resolution"] },
        { id: "SPA-5", errors: ["эпик SPA-9 не найден"] },
      ],
    };
    const log = vi.fn();

    const stop = startSweeper({ maintain: async () => report, intervalMs: 1000, log, warn: vi.fn(), messages: inRussian });
    await vi.advanceTimersByTimeAsync(0);
    await stop();

    expect(log.mock.calls).toEqual([
      ["Закрыты завершённые эпики: SPA-7, SPA-8"],
      ["Снова открыты эпики, в которых открыли задачу: SPA-6"],
      ["Эпики не закрываются, пока не разобраны файлы: /backlog/notes/project.md, /backlog/spa/SPA-9.md"],
      ["Удалены закрытые задачи: SPA-1"],
      ["Задачи менялись во время прохода, повторю при следующем: SPA-2, SPA-3"],
      ["Не удалось обновить задачи, исправьте файлы: SPA-4 (задача не может блокировать саму себя; reason задаётся только вместе с resolution), SPA-5 (эпик SPA-9 не найден)"],
    ]);
  });
});
