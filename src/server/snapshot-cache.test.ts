import { lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadBacklog } from "../core/store/load";
import { makeTempDir, projectFile, taskFile, writeFiles } from "../core/store/testing/temp-dirs";
import { createJournalSources } from "./journal-sources";
import { createRevisions } from "./revisions";
import { serverRu } from "./messages.ru";
import { createSnapshotCache } from "./snapshot-cache";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: vi.fn(actual.lstat), readFile: vi.fn(actual.readFile) };
});

describe("снимок беклога в сервере", () => {
  it("неудачное чтение не запоминается: следующее читает диск заново", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, "spa", "project.md"), { recursive: true });
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });

    await expect(snapshots.read()).rejects.toThrow();

    await rm(join(root, "spa", "project.md"), { recursive: true });
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1") });
    expect((await snapshots.read()).tasks.map((task) => task.id)).toEqual(["SPA-1"]);
  });

  it("повторное чтение после правки одной задачи не читает содержимое остальных и замечает внешнюю замену до события", async () => {
    const root = await makeTempDir();
    const first = join(root, "spa", "SPA-1.md");
    const second = join(root, "spa", "SPA-2.md");
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1"), "spa/SPA-2.md": taskFile("SPA-2") });
    await snapshots.read();

    await writeFiles(root, { "spa/SPA-1.md": taskFile("SPA-1", { priority: "high" }) });
    snapshots.forget([first]);
    const reads = vi.mocked(readFile).mockClear();
    const [updated, concurrent] = await Promise.all([snapshots.read(), snapshots.read()]);
    expect(updated.tasks).toMatchObject([{ priority: "high" }, { id: "SPA-2" }]);
    expect(concurrent.tasks).toEqual(updated.tasks);
    expect(reads.mock.calls.filter(([file]) => file === first || file === second)).toHaveLength(1);

    await writeFiles(root, { "spa/new": taskFile("SPA-2", { title: "Другая SPA-2" }) });
    await rename(join(root, "spa", "new"), second);
    await rm(first);
    snapshots.forget([first]);
    expect((await snapshots.read()).tasks).toMatchObject([{ id: "SPA-2", title: "Другая SPA-2" }]);
  });

  it("сверяет только файлы изменённых проектов и не теряет перенос во время чтения", async () => {
    const root = await makeTempDir();
    const first = join(root, "spa", "SPA-1.md");
    const moved = join(root, "web", "SPA-1.md");
    const otherTask = join(root, "app", "APP-1.md");
    const otherProject = join(root, "app", "project.md");
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1"),
      "web/project.md": projectFile("WEB"),
      "app/project.md": projectFile("APP"),
      "app/APP-1.md": taskFile("APP-1"),
    });
    await snapshots.read();

    const checks = vi.mocked(lstat).mockClear();
    const reads = vi.mocked(readFile).mockClear();
    await writeFiles(root, { "spa/SPA-1.md": taskFile("SPA-1", { priority: "high" }) });
    snapshots.forget([first]);
    const updated = await snapshots.read();
    expect(checks.mock.calls.some(([path]) => path === otherTask)).toBe(false);
    expect(reads.mock.calls.some(([path]) => path === otherProject)).toBe(false);
    expect(updated).toMatchObject(await loadBacklog(root));

    await rename(first, moved);
    snapshots.forget([first]);
    const pending = snapshots.read();
    snapshots.forget([moved]);
    const current = snapshots.read();
    await pending;
    expect(await current).toMatchObject(await loadBacklog(root));

    await writeFiles(root, { "app/APP-1.md": taskFile("APP-1", { title: "Другая APP-1" }) });
    snapshots.forget([join(root, "unknown")]);
    expect(await snapshots.read()).toMatchObject(await loadBacklog(root));
    await rm(otherTask);
    snapshots.forget([otherTask]);
    expect(await snapshots.read()).toMatchObject(await loadBacklog(root));
  });

  it("событие файла обновляет задачу даже при совпадении размера и времени записи", async () => {
    const root = await makeTempDir();
    const path = join(root, "spa", "SPA-1.md");
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1", { title: "Тест A" }) });
    await snapshots.read();
    const stamp = await lstat(path);
    await writeFiles(root, { "spa/SPA-1.md": taskFile("SPA-1", { title: "Тест B" }) });
    vi.mocked(lstat).mockResolvedValueOnce(stamp);
    snapshots.forget([path]);
    expect((await snapshots.read()).tasks[0]?.title).toBe("Тест B");
  });

  it("после смены префикса проекта неизменённый файл задачи больше не попадает в отчёт", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1") });
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });
    expect((await snapshots.read()).tasks.map((task) => task.id)).toEqual(["SPA-1"]);

    await writeFiles(root, { "spa/project.md": projectFile("WEB") });
    snapshots.forget([join(root, "spa", "project.md")]);
    const updated = await snapshots.read();

    expect(updated.tasks).toEqual([]);
    expect(updated.errors).toMatchObject([{ problems: [{ code: "prefix-mismatch", prefix: "WEB" }] }]);
  });

  it("сбой слушателя проектов не отклоняет чтение снимка, а уходит в предупреждение", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const warnings: string[] = [];
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async (text) => void warnings.push(text(serverRu)) });
    snapshots.onProjects(() => {
      throw new Error("слушатель упал");
    });

    expect((await snapshots.read()).projects.map((project) => project.id)).toEqual(["spa"]);
    expect(warnings).toEqual([expect.stringContaining("слушатель упал")]);
  });

  it("снимок, сброшенный во время загрузки, всё равно передаёт слушателям проекты, если новой загрузки не было", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const snapshots = createSnapshotCache({ root, revisions: createRevisions(), journalSources: createJournalSources(root), warn: async () => undefined });
    const announced: string[][] = [];
    snapshots.onProjects((projects) => announced.push(projects.map((project) => project.id)));

    const loading = snapshots.read();
    snapshots.forget();
    await loading;

    expect(announced).toEqual([["spa"]]);
  });
});
