import { assert, mockHost, mount, test } from "orca/testing";
import * as panelModule from "./panel";

function taskHost(port?: number) {
  let status: "backlog" | "in-progress" = "backlog";
  const host = mockHost({
    settings: port === undefined ? {} : { port },
    requests: {
      "backlog.list": () => ({
        workspaceId: "main",
        scope: "",
        project: "demo",
        tasks: [{ id: "PB-1", title: "Загрузка", type: "task", priority: "medium", status, projectId: "demo", blocked: false, blockerIds: [], link: null }],
      }),
    },
  });
  return { host, take: () => { status = "in-progress"; } };
}

test("после позднего backlog take обновляет карточку, сохраняя поиск и выбор", async () => {
  const { host, take } = taskHost();
  const panel = await mount(panelModule, { host });
  try {
    await panel.emit("workspace.changed", { context: { workspaceId: "main", displayName: "main", branch: "main", terminals: [] } });
    await panel.type({ label: "Поиск задач" }, "PB-1");
    await panel.toggle({ type: "Collapsible", text: /Загрузка/ });
    assert.ok(panel.find({ type: "Collapsible", text: /в беклоге/ }));
    take();
    await panel.post("backlog.changed", null);
    assert.ok(panel.find({ type: "Collapsible", text: /в работе/ }));
    assert.ok(panel.find({ type: "Link", text: "Открыть карточку" }));
    assert.equal(panel.valueOf({ label: "Поиск задач" }), "PB-1");
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.refusals, []);
  } finally {
    panel.unmount();
  }
});

for (const port of [undefined, 8123]) {
  test(`обе ссылки открывают веб-беклог на порту ${port ?? 4317}`, async () => {
    const { host } = taskHost(port);
    const panel = await mount(panelModule, { host });
    try {
      await panel.emit("workspace.changed", { context: { workspaceId: "main", displayName: "main", branch: "main", terminals: [] } });
      await panel.toggle({ type: "Collapsible", text: /Загрузка/ });
      const base = `http://localhost:${port ?? 4317}`;
      assert.equal(panel.find({ type: "Link", text: "Веб-беклог" })?.props.href, base);
      assert.equal(panel.find({ type: "Link", text: "Открыть карточку" })?.props.href, `${base}/p/demo/t/PB-1`);
      assert.deepEqual(panel.errors, []);
      assert.deepEqual(panel.refusals, []);
    } finally {
      panel.unmount();
    }
  });
}

test("после сброса пустого поиска можно раскрыть задачу и снова скрыть действия", async () => {
  const { host } = taskHost();
  const panel = await mount(panelModule, { host });
  try {
    await panel.emit("workspace.changed", { context: { workspaceId: "main", displayName: "main", branch: "main", terminals: [] } });
    await panel.type({ label: "Поиск задач" }, "PB-99");
    await panel.press({ text: "Сбросить поиск" });
    await panel.toggle({ type: "Collapsible", text: /Загрузка/ });
    assert.ok(panel.find({ type: "Button", text: "Взять в работу" }));
    await panel.toggle({ type: "Collapsible", text: /PB-1/ });
    assert.equal(panel.find({ type: "Button", text: "Взять в работу" }), null);
  } finally {
    panel.unmount();
  }
});
