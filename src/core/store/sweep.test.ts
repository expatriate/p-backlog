import "./testing/mock-lock-release";
import { readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { JournalEvent } from "../journal/events";
import { coreMessages } from "../messages";
import { formatLocalIso } from "../model/dates";
import { buildIndex, NO_UNLOADED_TASKS, taskProgress } from "../model/graph";
import { createTask } from "./create";
import { hasErrorCode } from "../errors";
import { temporaryPathFor } from "./atomic-write";
import { readJournal } from "./journal";
import { indexOfLoaded, loadBacklog } from "./load";
import { reserveIssuedUpTo } from "./projects";
import { sweepClosed } from "./sweep";
import { makeTempDir, projectFile, taskFile, writeFiles } from "./testing/temp-dirs";
import { failOnPathError } from "./testing/path-errors";
import { lockPathOf, failingLockRelease } from "./testing/locks";

const RU = coreMessages("ru");

vi.mock("./file-lock", async (importOriginal) => (await import("./testing/lock-wait")).fileLockWithShortWait(await importOriginal<typeof import("./file-lock")>()));

vi.mock("./projects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./projects")>();
  return { ...actual, reserveIssuedUpTo: vi.fn(actual.reserveIssuedUpTo) };
});

const NOW = new Date("2026-09-18T12:00:00Z");
const EXPIRED = "closed: 2026-09-10T10:00:00+03:00\n";
const FRESH = "closed: 2026-09-15T10:00:00+03:00\n";

async function exists(path: string): Promise<boolean> {
  return readFile(path).then(
    () => true,
    (error: unknown) => {
      if (hasErrorCode(error, "ENOENT")) return false;
      throw error;
    },
  );
}

describe("sweepClosed", () => {
  it("удаляет закрытые больше 7 дней назад, вычищает ссылки на них и резервирует номера", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}`),
      "spa/SPA-2.md": taskFile("SPA-2", "blockedBy: [SPA-1]\nrelated: [SPA-1, SPA-3]\n"),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${FRESH}`),
      "spa/SPA-4.md": taskFile("SPA-4", "status: cancelled\n"),
      "spa/SPA-5.md": taskFile("SPA-5", `type: epic\nstatus: done\n${EXPIRED}`),
      "spa/SPA-6.md": taskFile("SPA-6", "epic: SPA-5\n"),
      "spa/SPA-7.md": taskFile("SPA-7"),
    });
    const versionBefore = (await loadBacklog(root)).tasks.find((task) => task.id === "SPA-7")?.version;

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toEqual({ reopenedEpics: [], closedEpics: [], blockingFiles: [], deleted: ["SPA-1", "SPA-5"], conflicts: [], invalid: [] });
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(false);
    expect(await exists(join(root, "spa/SPA-5.md"))).toBe(false);
    const { projects, tasks, errors } = await loadBacklog(root);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    expect(errors).toEqual([]);
    expect(byId.get("SPA-2")).toMatchObject({ blockedBy: [], related: ["SPA-3"] });
    expect(byId.get("SPA-6")?.epic).toBeUndefined();
    expect(byId.get("SPA-4")?.closed).toBe(formatLocalIso(NOW));
    expect(byId.get("SPA-3")?.closed).toBe("2026-09-15T10:00:00+03:00");
    expect(byId.get("SPA-7")?.version).toBe(versionBefore);
    expect(projects[0]?.issuedUpTo).toBe(5);
  });

  it("при одном префиксе у двух проектов не удаляет задачу, на которую ссылается затенённая задача с тем же ID", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "aa/project.md": projectFile("SPA"),
      "aa/SPA-1.md": taskFile("SPA-1", "related: [SPA-2]\n"),
      "aa/SPA-2.md": taskFile("SPA-2", `status: done\n${EXPIRED}`),
      "bb/project.md": projectFile("SPA"),
      "bb/SPA-1.md": taskFile("SPA-1"),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report.deleted).toEqual([]);
    expect(await exists(join(root, "aa/SPA-2.md"))).toBe(true);
  });

  it("номер удалённой задачи не выдаётся повторно", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1"),
      "spa/SPA-2.md": taskFile("SPA-2", `status: done\n${EXPIRED}`),
    });
    await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);
    const loaded = await loadBacklog(root);
    const project = loaded.projects[0];
    if (!project) throw new Error("нет проекта");

    const result = await createTask(root, { project, input: { title: "Новая" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok && result.task.id).toBe("SPA-3");
  });

  it("без просроченных задач project.md не переписывается", async () => {
    const root = await makeTempDir();
    const projectText = projectFile("SPA");
    await writeFiles(root, { "spa/project.md": projectText, "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${FRESH}`) });

    expect(await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).toEqual({ reopenedEpics: [], closedEpics: [], blockingFiles: [], deleted: [], conflicts: [], invalid: [] });
    expect(await readFile(join(root, "spa/project.md"), "utf8")).toBe(projectText);
  });

  it("задача, которую нельзя записать по правилам, попадает в invalid с ошибкой, а не в conflicts", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1", "status: done\nblockedBy: [SPA-1]\n") });

    expect(await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).toEqual({
      closedEpics: [],
      reopenedEpics: [],
      blockingFiles: [],
      deleted: [],
      conflicts: [],
      invalid: [{ id: "SPA-1", errors: ["задача не может блокировать саму себя"] }],
    });
  });

  it("сначала закрывает завершённый эпик, потом удаляет его просроченную задачу; у эпика свой отсчёт", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toEqual({ reopenedEpics: [], closedEpics: ["SPA-1"], blockingFiles: [], deleted: ["SPA-2"], conflicts: [], invalid: [] });
    expect(await exists(join(root, "spa/SPA-2.md"))).toBe(false);
    const { tasks, errors } = await loadBacklog(root);
    expect(errors).toEqual([]);
    expect(tasks).toEqual([
      expect.objectContaining({
        id: "SPA-1",
        status: "done",
        closed: formatLocalIso(NOW),
        resolution: "epic-done",
        reason: "все задачи эпика закрыты: SPA-2",
      }),
    ]);
  });

  it("просроченная задача завершённого эпика, который не удалось закрыть, ждёт его закрытия", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\nblockedBy: [SPA-1]\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toEqual({
      closedEpics: [],
      reopenedEpics: [],
      blockingFiles: [],
      deleted: [],
      conflicts: [],
      invalid: [{ id: "SPA-1", errors: ["задача не может блокировать саму себя"] }],
    });
    expect(await exists(join(root, "spa/SPA-2.md"))).toBe(true);
    expect((await loadBacklog(root)).projects[0]?.issuedUpTo).toBeUndefined();
  });

  it("просроченная задача открытого эпика не удаляется, пока эпик не закроется: прогресс эпика не падает", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
      "spa/SPA-3.md": taskFile("SPA-3", "epic: SPA-1\n"),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report.deleted).toEqual([]);
    const { tasks } = await loadBacklog(root);
    const epic = tasks.find((task) => task.id === "SPA-1");
    expect(epic && taskProgress(epic, buildIndex(tasks, NO_UNLOADED_TASKS))).toBe(50);
  });

  it("просроченная задача эпика, чей файл не разобран, не удаляется: после починки файла эпик не теряет сделанное", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": "сломано",
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report.deleted).toEqual([]);
    expect(await exists(join(root, "spa/SPA-2.md"))).toBe(true);
  });

  it("неразобранный файл держит эпик своего проекта, но не чужого", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
      "spa/SPA-3.md": "сломано",
      "ti/project.md": projectFile("TI"),
      "ti/TI-1.md": taskFile("TI-1", "type: epic\n"),
      "ti/TI-2.md": taskFile("TI-2", `epic: TI-1\nstatus: done\n${FRESH}`),
      "notes/todo.md": "заметки",
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toEqual({
      closedEpics: ["TI-1"],
      reopenedEpics: [],
      blockingFiles: [join(root, "spa/SPA-3.md")],
      deleted: [],
      conflicts: [],
      invalid: [],
    });
    expect(await exists(join(root, "spa/SPA-2.md"))).toBe(true);
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-1")?.status).toBe("backlog");
  });

  it("задача, которая не записалась на нескольких шагах, попадает в итог один раз", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\nblockedBy: [SPA-1]\nrelated: [SPA-3]\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${FRESH}`),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${EXPIRED}`),
    });

    expect(await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).toEqual({
      closedEpics: [],
      reopenedEpics: [],
      blockingFiles: [],
      deleted: [],
      conflicts: [],
      invalid: [{ id: "SPA-1", errors: ["задача не может блокировать саму себя"] }],
    });
  });

  it("просроченный эпик, закрытый автоматически, с открытой задачей снова открывается, а не удаляется, и его сделанное остаётся", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `type: epic\nstatus: done\n${EXPIRED}resolution: epic-done\nreason: готово\n`),
      "spa/SPA-2.md": taskFile("SPA-2", "epic: SPA-1\n"),
      "spa/SPA-3.md": taskFile("SPA-3", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toEqual({ closedEpics: [], reopenedEpics: ["SPA-1"], blockingFiles: [], deleted: [], conflicts: [], invalid: [] });
    const byId = new Map((await loadBacklog(root)).tasks.map((task) => [task.id, task]));
    const epic = byId.get("SPA-1");
    expect([epic?.status, epic?.resolution, epic?.closed]).toEqual(["backlog", undefined, undefined]);
    expect(byId.get("SPA-2")?.epic).toBe("SPA-1");
    expect((await readJournal(join(root, "spa"), "spa")).events).toMatchObject([{ kind: "status", task: "SPA-1", from: "done", to: "backlog", via: "sweep" }]);
  });

  it("просроченный эпик, который не удалось снова открыть, не удаляется вместе со сделанным, пока в нём открытые задачи", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `type: epic\nblockedBy: [SPA-1]\nstatus: done\n${EXPIRED}resolution: epic-done\nreason: готово\n`),
      "spa/SPA-2.md": taskFile("SPA-2", "epic: SPA-1\n"),
      "spa/SPA-3.md": taskFile("SPA-3", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toMatchObject({ reopenedEpics: [], deleted: [], invalid: [{ id: "SPA-1", errors: ["задача не может блокировать саму себя"] }] });
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(true);
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-2")?.epic).toBe("SPA-1");
  });

  it("не удаляет просроченную задачу, пока ссылку на неё не удалось снять: иначе ссылка повиснет навсегда", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `type: epic\nstatus: done\n${EXPIRED}`),
      "spa/SPA-2.md": taskFile("SPA-2", "epic: SPA-1\nblockedBy: [SPA-2]\n"),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${EXPIRED}`),
    });

    const first = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);
    expect(first.deleted).toEqual(["SPA-3"]);
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(true);

    await writeFiles(root, { "spa/SPA-2.md": taskFile("SPA-2", "epic: SPA-1\n") });

    expect((await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).deleted).toEqual(["SPA-1"]);
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-2")?.epic).toBeUndefined();
  });

  it("задачу переоткрыли во время прохода — она не удаляется, и ссылки на неё остаются", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}`),
      "spa/SPA-2.md": taskFile("SPA-2", "blockedBy: [SPA-1]\n"),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${EXPIRED}`),
    });
    const actual = vi.mocked(reserveIssuedUpTo).getMockImplementation();
    vi.mocked(reserveIssuedUpTo).mockImplementationOnce(async (...args) => {
      await writeFiles(root, { "spa/SPA-1.md": taskFile("SPA-1", "status: in-progress\nrelated: [SPA-3]\n") });
      return actual ? actual(...args) : { ok: false, reason: "not-found" };
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toMatchObject({ deleted: [], conflicts: ["SPA-1"] });
    const { tasks } = await loadBacklog(root);
    expect(tasks.find((task) => task.id === "SPA-2")?.blockedBy).toEqual(["SPA-1"]);
    expect(tasks.find((task) => task.id === "SPA-1")?.status).toBe("in-progress");
  });

  it("убирает временные файлы, брошенные упавшей записью больше суток назад, свежие не трогает", async () => {
    const root = await makeTempDir();
    const abandoned = temporaryPathFor(join(root, "spa/SPA-1.md"));
    const inFlight = temporaryPathFor(join(root, "spa/SPA-1.md"));
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1") });
    await writeFile(abandoned, "x");
    await writeFile(inFlight, "x");
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000);
    await utimes(abandoned, twoDaysAgo, twoDaysAgo);
    await utimes(inFlight, NOW, NOW);

    await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(await exists(abandoned)).toBe(false);
    expect(await exists(inFlight)).toBe(true);
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(true);
  });

  it("занятая задача не мешает удалить остальные просроченные, а ссылки на неё остаются", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}`),
      "spa/SPA-2.md": taskFile("SPA-2", `status: done\n${EXPIRED}`),
      "spa/SPA-3.md": taskFile("SPA-3", "related: [SPA-1, SPA-2]\n"),
      "spa/.SPA-1.md.lock": "другой процесс",
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toMatchObject({ deleted: ["SPA-2"], conflicts: ["SPA-1"] });
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-3")?.related).toEqual(["SPA-1"]);
  });

  it("сбой проверки ссылки сохраняет всю цепочку и связи других задач", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}related: [SPA-2]\n`),
      "spa/SPA-2.md": taskFile("SPA-2", `status: done\n${EXPIRED}`),
      "spa/SPA-3.md": taskFile("SPA-3", "related: [SPA-1]\nblockedBy: [SPA-3]\n"),
      "spa/SPA-4.md": taskFile("SPA-4", "related: [SPA-2]\n"),
    });
    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);
    expect(report.deleted).toEqual([]);
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-4")?.related).toEqual(["SPA-2"]);
  });

  it("сохраняет цепочку зависимостей занятой задачи до следующего прохода", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}related: [SPA-2]\n`),
      "spa/SPA-2.md": taskFile("SPA-2", `status: done\n${EXPIRED}blockedBy: [SPA-3]\n`),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${EXPIRED}`),
      "spa/SPA-4.md": taskFile("SPA-4", `status: done\n${EXPIRED}`),
      "spa/SPA-5.md": taskFile("SPA-5", "related: [SPA-3, SPA-4]\n"),
      "spa/.SPA-1.md.lock": "другой процесс",
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toMatchObject({ deleted: ["SPA-4"], conflicts: ["SPA-1"] });
    expect((await loadBacklog(root)).tasks.find((task) => task.id === "SPA-5")?.related).toEqual(["SPA-3"]);
  });

  it("занятый эпик, который пора закрыть, не мешает удалить остальные просроченные", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", "type: epic\n"),
      "spa/SPA-2.md": taskFile("SPA-2", `epic: SPA-1\nstatus: done\n${EXPIRED}`),
      "spa/SPA-3.md": taskFile("SPA-3", `status: done\n${EXPIRED}`),
      "spa/.SPA-1.md.lock": "другой процесс",
    });

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    expect(report).toMatchObject({ closedEpics: [], deleted: ["SPA-3"], conflicts: ["SPA-1"] });
    expect(await exists(join(root, "spa/SPA-2.md"))).toBe(true);
  });

  it("неразобранный файл, когда закрывать нечего, в итог не попадает", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1"), "spa/SPA-2.md": "сломано" });

    expect(await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).toEqual({ reopenedEpics: [], closedEpics: [], blockingFiles: [], deleted: [], conflicts: [], invalid: [] });
  });

  it("удаление пишет в журнал снимок задачи от имени прохода", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\nresolution: fixed\nreason: исправлено\n${EXPIRED}`),
    });

    await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU);

    const journal = await readJournal(join(root, "spa"), "spa");
    expect(journal.events).toMatchObject([{ kind: "deleted", task: "SPA-1", via: "sweep", snapshot: { status: "done", resolution: "fixed" } }]);
  });

  it("удаление пишется в журнал после снятия блокировки задачи: её правку из веба или CLI не держит занятый журнал", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}`) });
    let lockedWhenDeletionJournaled: boolean | null = null;
    const journal = async (_projectDir: string, events: readonly JournalEvent[]) => {
      if (events.some((event) => event.kind === "deleted" && event.task === "SPA-1")) lockedWhenDeletionJournaled = await exists(join(root, "spa/.SPA-1.md.lock"));
    };

    const report = await sweepClosed(root, { now: NOW, onError: failOnPathError, journal }, RU);

    expect(report.deleted).toEqual(["SPA-1"]);
    expect(lockedWhenDeletionJournaled).toBe(false);
  });

  it("сбой снятия блокировки после удаления не выдаёт удалённое за неубранное: отчёт сохраняется, удаление в журнале, сбой — в onError", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}`) });
    const reported: string[] = [];

    const report = await failingLockRelease(join(root, "spa/SPA-1.md"), () => sweepClosed(root, { now: NOW, onError: (path) => reported.push(path) }, RU));

    expect(report.deleted).toEqual(["SPA-1"]);
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(false);
    expect((await readJournal(join(root, "spa"), "spa")).events).toContainEqual(expect.objectContaining({ kind: "deleted", task: "SPA-1" }));
    expect(reported).toEqual([lockPathOf(join(root, "spa/SPA-1.md"))]);
  });

  it("номер не зарезервирован — проход не удаляет задачи этого проекта", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1", `status: done\n${EXPIRED}resolution: fixed\nreason: x\n`),
    });
    vi.mocked(reserveIssuedUpTo).mockResolvedValueOnce({ ok: false, reason: "not-found" });

    expect((await sweepClosed(root, { now: NOW, onError: failOnPathError }, RU)).deleted).toEqual([]);
    expect(await exists(join(root, "spa/SPA-1.md"))).toBe(true);
  });
});
