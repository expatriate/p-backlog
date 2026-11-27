import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { buildIndex, NO_UNLOADED_TASKS } from "../../core/model/graph";
import { AllTasksProvider, type AllTasks } from "../app/all-tasks";
import { TestMessagesProvider } from "../testing/messages-provider";
import type { EpicChoices } from "./epic-choices";
import { DEFAULT_SORT, type ListParams } from "../app/list-params";
import { Toolbar } from "./Toolbar";

const NO_EPICS: EpicChoices = { epics: [], withoutEpicCount: 0 };
const NO_TASKS: AllTasks = { tasks: [], index: buildIndex([], NO_UNLOADED_TASKS), tones: new Map() };

function ToolbarHarness({ initial, tags = [], epicChoices = NO_EPICS }: { initial: ListParams["filter"]; tags?: string[]; epicChoices?: EpicChoices }) {
  const [params, setParams] = useState<ListParams>({ filter: initial, sort: DEFAULT_SORT });
  return (
    <TestMessagesProvider>
      <AllTasksProvider value={NO_TASKS}>
        <Toolbar params={params} onChange={setParams} tags={tags} epicChoices={epicChoices} autoClosedCount={0} />
      </AllTasksProvider>
    </TestMessagesProvider>
  );
}

function statusChip(name: string): HTMLElement {
  return within(screen.getByRole("group", { name: "Статус" })).getByRole("button", { name });
}

describe("тулбар фильтров", () => {
  it("последний выбранный статус не снимается: пустой фильтр статусов не показывал бы ни одной задачи", async () => {
    const user = userEvent.setup();
    render(<ToolbarHarness initial={{ statuses: ["backlog", "in-progress"] }} />);

    await user.click(screen.getByRole("button", { name: "Фильтры · 1" }));
    await user.click(statusChip("в работе"));
    await user.click(statusChip("в беклоге"));

    expect(statusChip("в беклоге").getAttribute("aria-pressed")).toBe("true");
    expect(statusChip("в беклоге").getAttribute("aria-disabled")).toBe("true");
    expect(statusChip("в работе").getAttribute("aria-disabled")).toBeNull();
  });

  it("после снятия исчезнувшего тега фокус остаётся в открытом списке тегов", async () => {
    const user = userEvent.setup();
    render(<ToolbarHarness initial={{ tags: ["missing"] }} tags={["ui"]} />);
    await user.click(screen.getByRole("button", { name: "Теги · 1" }));

    const missing = within(screen.getByRole("group", { name: "Список тегов" })).getByRole("button", { name: "#missing" });
    missing.focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("button", { name: "#missing" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Найти тег" }));
  });

  it("фильтр по эпику виден и снимается, даже когда в проекте нет эпиков", async () => {
    const user = userEvent.setup();
    render(<ToolbarHarness initial={{ statuses: ["backlog"], epic: "OF-1" }} />);

    expect(screen.getByRole("button", { name: /^Снять фильтр Эпик:/u }).textContent).toBe("Эпик: OF-1");

    await user.click(screen.getByRole("button", { name: /^Снять фильтр Эпик:/u }));

    expect(screen.queryByRole("button", { name: /^Снять фильтр Эпик:/u })).toBeNull();
  });

  it("чужой эпик из адреса отмечен в меню отдельным пунктом, фокус остаётся в меню", async () => {
    const user = userEvent.setup();
    const epicChoices: EpicChoices = { epics: [{ id: "SPA-1", title: "Эпик загрузки", tone: 1, taskCount: 2 }], withoutEpicCount: 0 };
    render(<ToolbarHarness initial={{ statuses: ["backlog"], epic: "OF-1" }} epicChoices={epicChoices} />);

    await user.click(screen.getByRole("button", { name: "Фильтры · 2" }));
    await user.click(screen.getByRole("button", { name: "Эпик: OF-1" }));

    const foreign = within(screen.getByRole("group", { name: "Эпики" })).getByRole("button", { name: /OF-1/ });
    expect(foreign.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Назад к фильтрам" }));
    expect(screen.getByRole("button", { name: /SPA-1/ }).getAttribute("aria-pressed")).toBe("false");
  });

  it("снятый эпик возвращает фокус на кнопку «Фильтры»", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ToolbarHarness initial={{ statuses: ["backlog"], epic: "OF-1" }} tags={["ui"]} />);

    screen.getByRole("button", { name: /^Снять фильтр Эпик:/u }).focus();
    await user.keyboard("{Enter}");

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Фильтры · 1" }));
    unmount();

    render(<ToolbarHarness initial={{ statuses: ["backlog"], epic: "OF-1" }} />);
    await user.click(screen.getByRole("button", { name: "Фильтры · 2" }));
    await user.click(screen.getByRole("button", { name: "Эпик: OF-1" }));
    await user.click(screen.getByRole("button", { name: "Любой эпик" }));

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Фильтры · 1" }));
  });
});
