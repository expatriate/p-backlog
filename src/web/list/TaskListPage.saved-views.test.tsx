import { act, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderApp, type RenderedApp } from "../testing/render-app";
import { LIST_FILES } from "../testing/task-list";

async function openSavedViews(app: RenderedApp) {
  await app.user.click(await screen.findByRole("button", { name: "Подборки" }));
  return screen.getByRole("group", { name: "Подборки" });
}

describe("подборки задач", () => {
  it("сохраняет фильтр, сортировку и доску, восстанавливает их на своём списке и удаляет подборку", async () => {
    const initial = new URLSearchParams({ q: "Таймауты", tag: "upload", priority: "high", unblocked: "1", sort: "title", dir: "asc", view: "board" });
    const app = await renderApp(LIST_FILES, `/?${initial}`);
    const menu = await openSavedViews(app);
    const name = within(menu).getByRole("textbox", { name: "Название подборки" });
    expect(document.activeElement).toBe(name);
    await app.user.type(name, "В работе #upload{Enter}");
    expect(screen.queryByRole("group", { name: "Подборки" })).toBeNull();

    await act(() => app.router.navigate("/p/spa"));
    const projectMenu = await openSavedViews(app);
    expect(within(projectMenu).queryByRole("button", { name: "В работе #upload" })).toBeNull();

    await act(() => app.router.navigate("/"));
    expect(screen.queryByRole("group", { name: "Подборки" })).toBeNull();
    await screen.findByRole("table");
    const saved = await openSavedViews(app);
    await app.user.tab();
    await app.user.tab();
    const apply = within(saved).getByRole("button", { name: "В работе #upload" });
    expect(document.activeElement).toBe(apply);
    await app.user.keyboard("{Enter}");

    expect(Object.fromEntries(new URL(app.route(), "http://localhost").searchParams)).toEqual(Object.fromEntries(initial));
    const board = await screen.findByRole("region", { name: "Доска задач" });
    expect(within(board).getByRole("link", { name: "Таймауты загрузки" })).toBeDefined();
    expect(within(board).queryByRole("link", { name: "Разобрать очередь" })).toBeNull();

    const removeFrom = await openSavedViews(app);
    await app.user.click(within(removeFrom).getByRole("button", { name: "Удалить подборку В работе #upload" }));
    expect(within(removeFrom).queryByRole("button", { name: "В работе #upload" })).toBeNull();
    expect(document.activeElement).toBe(within(removeFrom).getByRole("textbox", { name: "Название подборки" }));
  });
});
