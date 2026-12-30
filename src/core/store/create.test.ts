import { mkdir, readdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { coreMessages } from "../messages";
import type { Project } from "../model/types";
import { createProject, createTask } from "./create";
import { listDir, withFile } from "./fs-utils";
import { JOURNAL_FILE, readJournal } from "./journal";
import { compactJournal } from "./journal-compaction";
import { indexOfLoaded, loadBacklog, taskIdsOnDisk } from "./load";
import { sweepClosed } from "./sweep";
import { failingOnce } from "./testing/fs-failures";
import { makeTempDir, projectFile, taskFile, writeFiles } from "./testing/temp-dirs";
import { failOnPathError } from "./testing/path-errors";

vi.mock("./fs-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./fs-utils")>();
  return { ...actual, listDir: vi.fn(actual.listDir), withFile: vi.fn(actual.withFile) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

const AFTER_PUBLISH_FAILURES = [
  { name: "синхронизация каталога", happensHere: process.platform !== "win32", inject: <T>(projectDir: string, action: () => Promise<T>) => failingOnce(withFile, (path) => path === projectDir, action) },
  { name: "удаление временного файла", happensHere: true, inject: <T>(_projectDir: string, action: () => Promise<T>) => failingOnce(rm, (path) => String(path).endsWith(".tmp"), action) },
].filter(({ happensHere }) => happensHere);

const NOW = new Date("2026-09-17T14:50:00Z");

async function loadProject(root: string, id: string) {
  const loaded = await loadBacklog(root);
  const project = loaded.projects.find((candidate) => candidate.id === id);
  if (!project) throw new Error(`нет проекта ${id}`);
  return { loaded, project };
}

describe("createTask", () => {
  it.each(AFTER_PUBLISH_FAILURES)("сбой после создания файла ($name) не превращает созданную задачу в ошибку: событие created в журнале, сбой — в onError", async ({ inject }) => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");
    const projectDir = join(root, "spa");
    const reported: string[] = [];

    const result = await inject(projectDir, () => createTask(root, { project, input: { title: "Первая" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: (path) => reported.push(path) }));

    expect(result.ok && result.task.id).toBe("SPA-1");
    expect((await readJournal(projectDir, "spa")).events.map((event) => [event.task, event.kind])).toEqual([["SPA-1", "created"]]);
    expect(reported).toContain(join(projectDir, "SPA-1.md"));
  });

  it("EEXIST при записи в журнал после публикации не создаёт вторую задачу", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");
    const onError = (_path: string, error: unknown) => {
      throw error;
    };

    const creation = failingOnce(
      withFile,
      (path) => path === join(root, "spa", JOURNAL_FILE),
      () => createTask(root, { project, input: { title: "Первая" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError }),
      { code: "EEXIST" },
    );

    await expect(creation).rejects.toMatchObject({ code: "EEXIST" });
    expect((await loadBacklog(root)).tasks.map((task) => task.id)).toEqual(["SPA-1"]);
  });

  it("выдаёт следующий номер и пишет файл, который читается обратно", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-7.md": taskFile("SPA-7", "type: epic\n") });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, {
      project,
      input: { title: "Таймауты", priority: "high", tags: ["Upload"], epic: "SPA-7", source: "src/a.ts:1", body: "Описание\n\n- [ ] шаг" },
      index: indexOfLoaded(loaded),
      now: NOW,
      via: "cli",
      onError: failOnPathError,
    });

    expect(result).toMatchObject({ ok: true, task: { id: "SPA-8", status: "backlog", tags: ["upload"], epic: "SPA-7" } });
    const reloaded = await loadBacklog(root);
    expect(reloaded.errors).toEqual([]);
    expect(reloaded.tasks.find((task) => task.id === "SPA-8")).toEqual(result.ok ? result.task : undefined);
    expect(await readFile(join(root, "spa/SPA-8.md"), "utf8")).toContain("- [ ] шаг");
  });

  it("не выдаёт номера удалённых задач", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": `---\nname: spa\nprefix: SPA\nrepos: []\nissuedUpTo: 7\n---\n`, "spa/SPA-1.md": taskFile("SPA-1") });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "После удаления" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok && result.task.id).toBe("SPA-8");
  });

  it("файл задачи, удалённый вручную, не отдаёт свой номер: он записан в журнале", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1"),
      "spa/journal.jsonl": `${JSON.stringify({ at: "2026-09-16T10:00:00+03:00", task: "SPA-5", via: "cli", kind: "created", type: "task", priority: "medium", tags: [] })}\n`,
    });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "После ручного удаления" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok && result.task.id).toBe("SPA-6");
  });

  it("номер задачи, чьи события вычистило уплотнение журнала, не выдаётся снова", async () => {
    const root = await makeTempDir();
    const created = (id: string) => `${JSON.stringify({ at: "2026-01-05T10:00:00+03:00", task: id, via: "cli", kind: "created", type: "task", priority: "medium", tags: [] })}\n`;
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1"), "spa/journal.jsonl": ["SPA-1", "SPA-3", "SPA-5", "OLD-900"].map(created).join("") });
    await compactJournal(join(root, "spa"), await taskIdsOnDisk(join(root, "spa")), { now: NOW, onError: failOnPathError });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "После уплотнения" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect((await readJournal(join(root, "spa"), "spa")).events.map((event) => event.task)).not.toContain("SPA-5");
    expect(result.ok && result.task.id).toBe("SPA-6");
  });

  it("каталог и файл без .md с именем-ID не сдвигают номер новой задачи", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1"), "spa/SPA-12": "заметка" });
    await mkdir(join(root, "spa/SPA-9"));
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "Следующая" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok && result.task.id).toBe("SPA-2");
  });

  it("каталог с именем файла задачи занимает свой номер: новая задача получает следующий, а не id-exhausted", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1") });
    await mkdir(join(root, "spa/SPA-2.md"));
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "Следующая" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok && result.task.id).toBe("SPA-3");
  });

  it("не выдаёт номер задачи, которую sweep удалил после загрузки снимка", async () => {
    const root = await makeTempDir();
    await writeFiles(root, {
      "spa/project.md": projectFile("SPA"),
      "spa/SPA-1.md": taskFile("SPA-1"),
      "spa/SPA-2.md": taskFile("SPA-2", "status: done\nclosed: 2026-09-01T10:00:00+03:00\n"),
    });
    const { loaded, project } = await loadProject(root, "spa");
    const sweep = await sweepClosed(root, { now: NOW, onError: failOnPathError }, coreMessages("ru"));

    const result = await createTask(root, { project, input: { title: "После sweep" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(sweep.deleted).toEqual(["SPA-2"]);
    expect(result.ok && result.task.id).toBe("SPA-3");
  });

  it("отклоняет задачу, нарушающую правила, и не создаёт файл", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "X", epic: "SPA-99" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result).toEqual({ ok: false, reason: "invalid", problems: [{ code: "epic-missing", epic: "SPA-99" }] });
    expect((await loadBacklog(root)).tasks).toEqual([]);
  });

  it("отклоняет пустой заголовок", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");
    expect((await createTask(root, { project, input: { title: "  " }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError })).ok).toBe(false);
  });

  it("параллельные создания получают разные ID", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, n) => createTask(root, { project, input: { title: `Задача ${n}` }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError })),
    );

    const ids = results.map((result) => (result.ok ? result.task.id : "ошибка"));
    expect(new Set(ids).size).toBe(10);
    expect((await loadBacklog(root)).tasks).toHaveLength(10);
  });

  it("пишет в журнал проекта событие создания", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded, project } = await loadProject(root, "spa");

    const result = await createTask(root, { project, input: { title: "Новая", priority: "high", source: "src/a.ts:1" }, index: indexOfLoaded(loaded), now: NOW, via: "cli", onError: failOnPathError });

    expect(result.ok).toBe(true);
    const journal = await readJournal(join(root, "spa"), "spa");
    expect(journal.events).toMatchObject([{ kind: "created", task: "SPA-1", via: "cli", priority: "high", source: "src/a.ts:1" }]);
  });
});

describe("createProject", () => {
  it.each(AFTER_PUBLISH_FAILURES)("сбой после создания project.md ($name) не превращает созданный проект в ошибку, сбой — в onError", async ({ inject }) => {
    const root = await makeTempDir();
    const reported: string[] = [];

    const project = await inject(join(root, "spa"), () => createProject(root, "/work/spa", [], (path) => reported.push(path)));

    expect(project).toMatchObject({ id: "spa", prefix: "SPA" });
    expect((await loadBacklog(root)).projects.map((loaded) => loaded.id)).toEqual(["spa"]);
    expect(reported).toContain(join(root, "spa", "project.md"));
  });

  it("учитывает каталог другого проекта с тем же именем в другом регистре", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "Spa/project.md": projectFile("OLD") });
    const project = await createProject(root, "/repo/spa", [], failOnPathError);
    expect(project.id).toBe("spa-2");
    expect((await loadBacklog(root)).projects.map(({ id }) => id)).toEqual(["Spa", "spa-2"]);
  });

  it("выводит id и префикс из имени репозитория и избегает занятых", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": projectFile("SPA") });
    const { loaded } = await loadProject(root, "spa");

    const project = await createProject(root, "/work/other/spa", loaded.projects, failOnPathError);

    expect(project).toMatchObject({ id: "spa-2", prefix: "SPA2", name: "spa", repos: ["/work/other/spa"] });
    const reloaded = await loadBacklog(root);
    expect(reloaded.projects.map((candidate) => candidate.id)).toEqual(["spa", "spa-2"]);
  });

  it("не берёт префикс, который заняли файлы задач проекта с неразобранным project.md", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": "сломано", "spa/SPA-1.md": taskFile("SPA-1") });

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project.prefix).not.toBe("SPA");
  });

  it("не берёт префикс, объявленный в project.md с битым YAML, даже без файлов задач", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/project.md": "---\nname: spa\nprefix: SPA\nrepos: [/a\n---\n" });

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project.prefix).not.toBe("SPA");
  });

  it("каталог, который параллельное создание уже завело, но ещё не записало project.md, занимается, а не обходится как spa-2", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, "spa"), { recursive: true });

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project.id).toBe("spa");
  });

  it("два одновременных создания проекта для одного репозитория получают один и тот же проект", async () => {
    const root = await makeTempDir();

    const [first, second] = await Promise.all([createProject(root, "/work/spa", [], failOnPathError), createProject(root, "/work/spa", [], failOnPathError)]);

    expect(first).toEqual(second);
    expect((await loadBacklog(root)).projects.map((project) => project.id)).toEqual(["spa"]);
  });

  it("два одновременных создания проекта для разных репозиториев с одним именем получают каждый свой проект", async () => {
    const root = await makeTempDir();

    const [first, second] = await Promise.all([createProject(root, "/a/spa", [], failOnPathError), createProject(root, "/b/spa", [], failOnPathError)]);

    expect([first.repos, second.repos]).toEqual([["/a/spa"], ["/b/spa"]]);
    expect(first.prefix).not.toBe(second.prefix);
    const reloaded = await loadBacklog(root);
    expect(reloaded.projects.map((project) => [project.id, project.repos]).sort()).toEqual(
      [
        [first.id, first.repos],
        [second.id, second.repos],
      ].sort(),
    );
  });

  it("каталог с файлами .md без project.md не занимается, а обходится", async () => {
    const root = await makeTempDir();
    await writeFiles(root, { "spa/notes.md": "заметки" });

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project.id).toBe("spa-2");
    expect(await readFile(join(root, "spa", "notes.md"), "utf8")).toBe("заметки");
  });

  it("project.md того же репозитория, появившийся в каталоге к моменту его листинга, присоединяется, а не заводит spa-2", async () => {
    const root = await makeTempDir();
    await mkdir(join(root, "spa"), { recursive: true });
    const { listDir: listActual } = await vi.importActual<typeof import("./fs-utils")>("./fs-utils");
    let concurrent: Promise<Project> | undefined;
    vi.mocked(listDir).mockImplementation(async (...args) => {
      if (concurrent === undefined && args[0] === join(root, "spa")) {
        concurrent = createProject(root, "/work/spa", [], failOnPathError);
        await concurrent;
      }
      return listActual(...args);
    });

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project).toEqual(await concurrent);
    expect((await loadBacklog(root)).projects.map((candidate) => candidate.id)).toEqual(["spa"]);
  });

  it.skipIf(process.platform === "win32")("не пишет project.md в посторонний каталог за ссылкой", async () => {
    const outside = await makeTempDir();
    const root = await makeTempDir();
    await symlink(outside, join(root, "spa"));
    const project = await createProject(root, "/work/spa", [], failOnPathError);
    expect(project.id).not.toBe("spa");
    expect(await readdir(outside)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("ссылка на каталог проекта того же репозитория присоединяется, а не заводит spa-2 (ссылки на Windows требуют прав)", async () => {
    const outside = await makeTempDir();
    const root = join(outside, "backlog");
    await writeFiles(outside, { "sync/spa/project.md": projectFile("SPA", ["/work/spa"]) });
    await mkdir(root);
    await symlink(join(outside, "sync/spa"), join(root, "spa"));

    const project = await createProject(root, "/work/spa", [], failOnPathError);

    expect(project).toMatchObject({ id: "spa", prefix: "SPA" });
    expect(await readdir(root)).toEqual(["spa"]);
  });

  it("создаёт корневой каталог, если его нет", async () => {
    const root = join(await makeTempDir(), "backlog");
    const project = await createProject(root, "/work/partner-workspace", [], failOnPathError);
    expect(project).toMatchObject({ id: "partner-workspace", prefix: "PW" });
  });
});
