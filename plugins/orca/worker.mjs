import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const taskIdPattern = /^[A-Z][A-Z0-9]{0,9}-[1-9]\d*$/;
const path = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(delimiter);

async function openTasks(workspace, signal) {
  try {
    const { stdout } = await exec("backlog", ["list", "--json"], {
      cwd: workspace.path,
      env: { ...process.env, PATH: path },
      signal,
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Команда backlog недоступна на этом Mac.", { cause: error });
    if (error.code === 2) throw new Error("У этого репозитория пока нет проекта в p-backlog.", { cause: error });
    throw new Error(error.stderr?.trim() || "Не удалось получить задачи из p-backlog.", { cause: error });
  }
}

export default function activate(orca) {
  const starting = new Set();
  const host = (method, params) => orca.host.call(method, params);

  async function currentWorkspace() {
    const context = await host("workspace.readContext", {});
    if (!context?.workspaceId) throw new Error("Откройте репозиторий в Orca.");
    const { workspaces } = await host("workspace.list", {});
    const workspace = workspaces.find(({ id }) => id === context.workspaceId);
    if (!workspace?.projectId || workspace.kind !== "worktree") throw new Error("Откройте Git-репозиторий в Orca.");
    if (workspace.hostId && workspace.hostId !== "local") throw new Error("Панель читает беклог в локальных worktree.");
    return { workspace, workspaces };
  }

  orca.panels.handle("backlog.list", async (_, { signal }) => {
    const { workspace } = await currentWorkspace();
    const tasks = await openTasks(workspace, signal);
    return {
      workspaceId: workspace.id,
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
      })),
    };
  });

  orca.panels.handle("backlog.start", async (input, { signal }) => {
    const { workspace, workspaces } = await currentWorkspace();
    if (input?.workspaceId !== workspace.id) throw new Error("Рабочая область сменилась. Выберите задачу снова.");
    if (typeof input.id !== "string" || !taskIdPattern.test(input.id)) throw new Error("Некорректный ID задачи.");
    const key = `${workspace.projectId}:${input.id}`;
    const alreadyOpened = workspaces.some(({ projectId, name }) => projectId === workspace.projectId && name.startsWith(`${input.id} · `));
    if (starting.has(key) || alreadyOpened) throw new Error("Для этой задачи уже создаётся или открыт worktree в Orca.");
    starting.add(key);
    try {
      const tasks = await openTasks(workspace, signal);
      const task = tasks.find(({ id }) => id === input.id);
      if (!task || task.type === "epic" || task.blocked || task.status === "blocked") {
        throw new Error("Задача сейчас недоступна для запуска. Обновите список.");
      }
      const current = await host("workspace.readContext", {});
      if (current?.workspaceId !== workspace.id) throw new Error("Рабочая область сменилась. Выберите задачу снова.");
      return await host("workspace.create", {
        projectId: workspace.projectId,
        hostId: "local",
        name: `${task.id} · ${task.title.slice(0, 72)}`,
        agent: "codex",
        prompt: `Возьми задачу ${task.id} через backlog take ${task.id}, прочитай её описание и инструкции репозитория. Если команда откажет, сообщи причину и остановись.`,
        open: true,
      });
    } finally {
      starting.delete(key);
    }
  });
}
