import { assert, mockHost, mount, test } from "orca/testing";
import * as panelModule from "./panel";

test("после позднего backlog take обновляет карточку, сохраняя поиск и выбор", async () => {
  let status: "backlog" | "in-progress" = "backlog";
  const host = mockHost({
    requests: {
      "backlog.list": () => ({
        workspaceId: "main",
        scope: "",
        project: "demo",
        tasks: [{ id: "PB-1", title: "Загрузка", type: "task", priority: "medium", status, projectId: "demo", blocked: false, blockerIds: [], link: null }],
      }),
    },
  });
  const panel = await mount(panelModule, { host });
  try {
    await panel.emit("workspace.changed", { context: { workspaceId: "main", displayName: "main", branch: "main", terminals: [] } });
    await panel.type({ label: "Поиск задач" }, "PB-1");
    await panel.press({ type: "ListItem", text: /Загрузка/ });
    assert.ok(panel.find({ type: "Badge", text: "в беклоге" }));
    status = "in-progress";
    await panel.post("backlog.changed", null);
    assert.ok(panel.find({ type: "Badge", text: "в работе" }));
    assert.equal(panel.valueOf({ label: "Поиск задач" }), "PB-1");
    assert.deepEqual(panel.errors, []);
    assert.deepEqual(panel.refusals, []);
  } finally {
    panel.unmount();
  }
});
