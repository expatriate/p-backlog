import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, watch } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const taskIdPattern = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d*$/;

function listCommand() {
  const args = ["list", "--json"];
  const path = process.env.PATH ?? "";
  if (process.platform !== "win32") {
    return { file: "backlog", args, path: [path, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(delimiter) };
  }

  const directories = path.split(delimiter).map((dir) => dir.replace(/^"(.*)"$/, "$1")).filter(isAbsolute);
  function findInPath(...parts) {
    for (const dir of directories) {
      const candidate = join(dir, ...parts);
      if (existsSync(candidate)) return candidate;
    }
  }
  const file = findInPath("node.exe");
  const cli = findInPath("node_modules", "p-backlog", "dist", "cli.js");
  if (!file || !cli) throw new Error("Проверьте, что Node.js и каталог глобальных команд npm добавлены в PATH.");
  return { file, args: [cli, ...args], path };
}

const refreshDelayMs = 180;
let watchedRoot;
const watchers = [];
let pendingRefresh;

export function deactivate() {
  clearTimeout(pendingRefresh);
  for (const watcher of watchers.splice(0)) watcher.close();
  watchedRoot = undefined;
}

function backlogRoot(cwd, directory) {
  const configured = directory || process.env.BACKLOG_DIR || "~/backlog";
  const expanded = configured.replace(/^~(?:[\\/]|$)/, () => homedir() + sep);
  if (directory && !isAbsolute(expanded)) throw new Error("Укажите в настройках абсолютный путь к беклогу или путь от ~/.");
  return resolve(cwd, expanded);
}

function watchBacklog(orca, root) {
  if (watchedRoot === root) return;
  deactivate();

  function refresh() {
    clearTimeout(pendingRefresh);
    pendingRefresh = setTimeout(() => orca.panels.post("backlog.changed", null), refreshDelayMs);
  }

  function observe(directory, onChange) {
    try {
      const target = realpathSync(directory);
      const watcher = watch(target, { persistent: false }, onChange);
      watcher.on("error", (error) => {
        watchedRoot = undefined;
        orca.log(error.message);
      });
      watchers.push(watcher);
    } catch (error) {
      orca.log(error.message);
    }
  }

  try {
    const projects = readdirSync(root, { withFileTypes: true });
    observe(root, (event, name) => {
      if (event === "rename" && !name?.startsWith(".")) {
        watchedRoot = undefined;
        refresh();
      }
    });
    for (const entry of projects) {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      observe(join(root, entry.name), (_, file) => {
        if (!file || file.endsWith(".md")) refresh();
      });
    }
    watchedRoot = root;
  } catch (error) {
    orca.log(`Не удалось включить автообновление беклога: ${error.message}`);
  }
}

async function openTasks({ workspace, root }, signal) {
  const { file, args, path } = listCommand();
  try {
    const { stdout } = await exec(file, args, {
      cwd: workspace.path,
      env: { ...process.env, PATH: path, BACKLOG_DIR: root },
      signal,
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Команда backlog недоступна в окружении Orca.", { cause: error });
    if (error.code === 2) throw new Error("У этого репозитория пока нет проекта в p-backlog. Создайте первую задачу командой backlog new в репозитории или добавьте его путь в repos файла project.md.", { cause: error });
    throw new Error(error.stderr?.trim() || "Не удалось получить задачи из p-backlog.", { cause: error });
  }
}

function localWorktrees(workspaces, projectId) {
  return workspaces.filter((item) => item.projectId === projectId && item.kind === "worktree" && (!item.hostId || item.hostId === "local"));
}

function workspaceLinks(worktrees, saved, truncated) {
  const worktreeIds = new Set(worktrees.map(({ id }) => id));
  const links = new Map();
  const linked = new Set();
  for (const [id, link] of Object.entries(saved ?? {})) {
    if (worktreeIds.has(link.workspaceId)) {
      links.set(id, link);
      linked.add(link.workspaceId);
    }
  }
  if (truncated) return { links, worktreeIds };
  for (const { id, name } of worktrees) {
    const [taskId, title] = name.split(" · ", 2);
    if (title && taskIdPattern.test(taskId) && !links.has(taskId) && !linked.has(id)) links.set(taskId, { workspaceId: id });
  }
  return { links, worktreeIds };
}

export default function activate(orca) {
  let pending = Promise.resolve();
  function serialized(action) {
    const result = pending.then(action);
    pending = Promise.allSettled([result]);
    return result;
  }

  const host = (method, params) => orca.host.call(method, params);

  async function currentWorkspace() {
    const context = await host("workspace.readContext", {});
    if (!context?.workspaceId) throw new Error("Откройте репозиторий в Orca.");
    const { workspaces, truncated } = await host("workspace.list", {});
    const workspace = workspaces.find(({ id }) => id === context.workspaceId);
    if (!workspace?.projectId || workspace.kind !== "worktree") throw new Error("Откройте Git-репозиторий в Orca.");
    if (workspace.hostId && workspace.hostId !== "local") throw new Error("Панель читает беклог в локальных worktree.");
    const worktrees = localWorktrees(workspaces, workspace.projectId);
    const root = backlogRoot(workspace.path, await orca.settings.get("backlogDir"));
    const custom = root !== join(homedir(), "backlog");
    const scope = custom ? ":" + createHash("sha256").update(root).digest("hex").slice(0, 16) : "";
    const key = `worktrees:${workspace.projectId}${scope}`;
    const saved = await orca.storage.get(key);
    const { links, worktreeIds } = workspaceLinks(worktrees, saved, truncated || custom);
    const save = () => orca.storage.set(key, Object.fromEntries(links));
    if (!truncated && JSON.stringify(saved ?? {}) !== JSON.stringify(Object.fromEntries(links))) await save();
    return { workspace, worktreeIds, links, save, truncated, root, custom, scope };
  }

  orca.panels.handle("backlog.list", async (_, { signal }) => {
    const state = await serialized(currentWorkspace);
    const { workspace, links, root } = state;
    watchBacklog(orca, root);
    const tasks = await openTasks(state, signal);
    return {
      workspaceId: workspace.id,
      scope: state.scope,
      project: workspace.project || workspace.name,
      tasks: tasks.map(({ id, title, type, priority, status, projectId, blocked, openBlockers }) => ({
        id,
        title,
        type,
        priority,
        status,
        projectId,
        blocked,
        blockerIds: openBlockers.map(({ id }) => id),
        link: links.get(id) ?? null,
      })),
    };
  });

  async function createWorkspace(task, { workspace, worktreeIds, root, custom }) {
    const directory = custom ? `Для всех команд backlog задай переменную окружения BACKLOG_DIR со значением ${JSON.stringify(root)}. ` : "";
    const name = `${custom ? "p-backlog " : ""}${task.id} · ${task.title.slice(0, 72)}`;
    try {
      const { workspaceId } = await host("workspace.create", {
        projectId: workspace.projectId,
        hostId: "local",
        name,
        agent: "codex",
        prompt: `${directory}Возьми задачу ${task.id} через backlog take ${task.id}, прочитай её описание и инструкции репозитория. Если команда откажет, сообщи причину и остановись.`,
        open: true,
      });
      return { workspaceId };
    } catch (error) {
      const { workspaces } = await host("workspace.list", {});
      const added = localWorktrees(workspaces, workspace.projectId).filter((item) => !worktreeIds.has(item.id));
      const reported = added.find(({ id }) => error.message?.endsWith(`the workspace was created: ${id}`));
      const matching = added.filter((item) => item.name === name);
      const created = reported ?? (matching.length === 1 ? matching[0] : undefined);
      if (!created) throw error;
      return { workspaceId: created.id, launchFailed: true };
    }
  }

  async function start(input, { signal }) {
    signal.throwIfAborted();
    if (typeof input?.id !== "string" || !taskIdPattern.test(input.id)) throw new Error("Некорректный ID задачи.");
    const state = await currentWorkspace();
    if ((input.scope ?? "") !== state.scope) throw new Error("Каталог беклога изменился. Обновите список.");
    const { workspace, links } = state;
    if (input.workspaceId !== workspace.id) throw new Error("Рабочая область сменилась. Выберите задачу снова.");
    const link = links.get(input.id);
    if (input.openId && input.openId !== link?.workspaceId) throw new Error("Worktree изменился. Обновите список.");
    if (link) {
      await host("workspace.open", { workspaceId: link.workspaceId });
      return "opened";
    }
    if (state.truncated) throw new Error("Список рабочих областей неполный. Проверьте worktree в Orca.");
    const tasks = await openTasks(state, signal);
    const task = tasks.find(({ id }) => id === input.id);
    if (!task || task.type === "epic" || task.blocked || task.status === "blocked") throw new Error("Задача сейчас недоступна для запуска. Обновите список.");
    const current = await host("workspace.readContext", {});
    if (current?.workspaceId !== workspace.id) throw new Error("Рабочая область сменилась. Выберите задачу снова.");
    if (backlogRoot(workspace.path, await orca.settings.get("backlogDir")) !== state.root) throw new Error("Каталог беклога изменился. Обновите список.");
    signal.throwIfAborted();
    const created = await createWorkspace(task, state);
    links.set(task.id, created);
    await state.save();
    return created.launchFailed ? "partial" : "created";
  }

  orca.panels.handle("backlog.start", (input, context) => serialized(() => start(input, context)));
}
