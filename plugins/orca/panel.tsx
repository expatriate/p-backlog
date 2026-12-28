import { Badge, Button, Card, EmptyState, IconButton, Input, Link, List, ListItem, Row, Spinner, Stack, Text, atom, on, plugin, read, set, settings } from "orca";
import type { PanelContext } from "orca";

type Task = {
  id: string;
  title: string;
  type: string;
  priority: keyof typeof priorities;
  status: keyof typeof statuses;
  projectId: string;
  blocked: boolean;
  blockerIds: string[];
  link: { workspaceId: string; launchFailed?: boolean } | null;
};

type Snapshot = { workspaceId: string; scope: string; project: string; tasks: Task[] };

declare module "orca" {
  interface PluginRequests {
    "backlog.list": { input: null; output: Snapshot };
    "backlog.start": { input: { workspaceId: string; scope: string; id: string; openId: string | null }; output: "created" | "opened" | "partial" };
  }
}

const priorities = { critical: "критичный", high: "высокий", medium: "средний", low: "низкий" };
const statuses = { backlog: "в беклоге", "in-progress": "в работе", blocked: "заблокирована" };
const pageSize = 12;
const backlogUrl = atom("");
const portError = atom(false);
const data = atom<Snapshot | null>(null);
const error = atom("");
const query = atom("");
const selected = atom("");
const limit = atom(pageSize);
const launching = atom(false);
const launchMessage = atom("");
let requestNumber = 0;
let addressRequest = 0;

async function refresh() {
  const request = ++requestNumber;
  set(error, "");
  try {
    const snapshot = await plugin.request("backlog.list", null);
    if (request === requestNumber) set(data, snapshot);
  } catch (cause) {
    if (request !== requestNumber) return;
    set(data, null);
    set(error, cause instanceof Error ? cause.message : String(cause));
  }
}

async function loadWebAddress() {
  const request = ++addressRequest;
  set(backlogUrl, "");
  try {
    const port = await settings.get("port");
    if (request !== addressRequest) return;
    set(backlogUrl, `http://localhost:${typeof port === "number" ? port : 4317}`);
    set(portError, false);
  } catch {
    if (request === addressRequest) set(portError, true);
  }
}

export function setup(context: PanelContext) {
  let workspaceId: string | undefined;
  void loadWebAddress();
  context.subscriptions.push(
    plugin.on("backlog.changed", refresh),
    settings.onDidChange(({ key }) => {
      if (key === "port") void loadWebAddress();
      if (key !== "backlogDir") return;
      set(data, null);
      set(selected, "");
      set(launchMessage, "");
      void refresh();
    }),
    on("workspace.changed", ({ context: workspace }) => {
      if (workspace?.workspaceId === workspaceId && requestNumber > 0) return;
      workspaceId = workspace?.workspaceId;
      set(data, null);
      set(selected, "");
      set(query, "");
      set(limit, pageSize);
      set(launchMessage, "");
      void refresh();
    }),
  );
}

async function start(snapshot: Snapshot, task: Task) {
  if (read(launching)) return;
  set(launching, true);
  set(launchMessage, "");
  try {
    const action = await plugin.request("backlog.start", { workspaceId: snapshot.workspaceId, scope: snapshot.scope, id: task.id, openId: task.link?.workspaceId ?? null });
    if (action === "created") set(launchMessage, `Codex запущен для ${task.id}.`);
    if (action === "partial") set(launchMessage, `Worktree для ${task.id} создан. Запустите Codex вручную.`);
    await refresh();
  } catch (cause) {
    set(launchMessage, cause instanceof Error ? cause.message : String(cause));
  } finally {
    set(launching, false);
  }
}

function TaskDetails({ task, snapshot }: { task: Task; snapshot: Snapshot }) {
  const working = read(launching);
  const isEpic = task.type === "epic";
  const isBlocked = task.blocked || task.status === "blocked";
  const canStart = !isEpic && !isBlocked;
  const baseUrl = read(backlogUrl);
  const url = `${baseUrl}/p/${encodeURIComponent(task.projectId)}/t/${encodeURIComponent(task.id)}`;
  return (
    <Card title={task.id}>
      <Stack gap="sm">
        <Text weight="semibold">{task.title}</Text>
        <Row gap="xs" wrap>
          <Badge tone={isBlocked ? "warning" : "neutral"}>{statuses[task.status]}</Badge>
          <Badge tone={task.priority === "high" || task.priority === "critical" ? "warning" : "neutral"}>{priorities[task.priority]}</Badge>
          {isEpic && <Badge>эпик</Badge>}
        </Row>
        {task.link?.launchFailed && <Text tone="warning">Автозапуск Codex не удался. Откройте worktree и запустите Codex вручную.</Text>}
        {task.blockerIds.length > 0 && <Text tone="warning">Блокируют {task.blockerIds.join(", ")}</Text>}
        <Row gap="sm" wrap>
          {task.link ? (
            <Button icon="folder" size="sm" disabled={working} onPress={() => start(snapshot, task)}>Открыть worktree</Button>
          ) : canStart && <Button icon="play" size="sm" disabled={working} onPress={() => start(snapshot, task)}>{working ? "Запускаю…" : "Взять в работу"}</Button>}
          {baseUrl && <Link href={url}>Открыть карточку</Link>}
        </Row>
      </Stack>
    </Card>
  );
}

export default function Panel() {
  const baseUrl = read(backlogUrl);
  const snapshot = read(data);
  const failure = read(error);
  const search = read(query);
  const selection = read(selected);
  const taskLimit = read(limit);
  const message = read(launchMessage);
  const filter = search.trim().toLocaleLowerCase();
  const tasks = snapshot?.tasks.filter((task) => `${task.id} ${task.title}`.toLocaleLowerCase().includes(filter)) ?? [];

  return (
    <Stack gap="sm">
      <Row align="center" justify="between" gap="sm">
        <Text weight="semibold">{snapshot?.project ?? "p-backlog"}</Text>
        <Row align="center" gap="sm">
          {baseUrl && <Link href={baseUrl}>Веб-беклог</Link>}
          <IconButton label="Обновить задачи" icon="refresh" variant="ghost" onPress={() => { void loadWebAddress(); return refresh(); }} />
        </Row>
      </Row>
      {read(portError) && <Text tone="warning">Не удалось прочитать порт. Обновите задачи.</Text>}
      {message && <Text>{message}</Text>}
      {failure ? (
        <EmptyState title={failure} />
      ) : !snapshot ? (
        <Spinner label="Загружаю задачи" />
      ) : (
        <Stack gap="sm">
          <Input type="search" label="Поиск задач" labelHidden placeholder="Поиск по ID или названию" value={search} onChange={(value) => { set(query, value); set(limit, pageSize); }} />
          {tasks.length === 0 && <EmptyState title={filter ? "Задачи не найдены" : "Нет открытых задач"} />}
          {tasks.slice(0, taskLimit).map((task) => (
            <Stack key={task.id} gap="xs">
              <List label={task.id}>
                <ListItem
                  title={task.title}
                  description={`${task.id} · ${task.type === "epic" ? "эпик · " : ""}${priorities[task.priority]} · ${task.blocked ? "есть блокеры" : statuses[task.status]}`}
                  current={selection === task.id}
                  onPress={() => set(selected, selection === task.id ? "" : task.id)}
                />
              </List>
              {selection === task.id && <TaskDetails task={task} snapshot={snapshot} />}
            </Stack>
          ))}
          {tasks.length > taskLimit && <Button variant="ghost" onPress={() => set(limit, taskLimit + pageSize)}>Показать ещё</Button>}
        </Stack>
      )}
    </Stack>
  );
}
