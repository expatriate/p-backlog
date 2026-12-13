import { join } from "node:path";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { projectFile, taskFile, writeFiles } from "../../core/store/testing/temp-dirs";
import { interceptApi, renderApp } from "../testing/render-app";

const FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile("SPA-1", { title: "Таймауты загрузки" }),
  "spa/SPA-3.md": taskFile("SPA-3", { title: "Разобрать очередь", priority: "low" }),
};

function countTaskLoads() {
  const loads = { started: 0, inFlight: 0, eventsOpened: false };
  const beforeRender = interceptApi(async (path, _init, passOn) => {
    if (path === "/api/events") loads.eventsOpened = true;
    if (path !== "/api/tasks") return passOn();
    loads.started++;
    loads.inFlight++;
    try {
      return await passOn();
    } finally {
      loads.inFlight--;
    }
  });
  const settled = () => waitFor(() => expect(loads).toMatchObject({ eventsOpened: true, inFlight: 0 }));
  return { loads, beforeRender, settled };
}

describe("позднее подключение ленты", () => {
  it.each([false, true])("повторяет загрузку только при изменении снимка (правка — %s)", async (changed) => {
    const connect: PromiseWithResolvers<void> = Promise.withResolvers();
    let tasks = 0;
    let projects = 0;
    const app = await renderApp(FILES, "/", undefined, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/events") await connect.promise;
        if (path === "/api/tasks") tasks++;
        if (path === "/api/projects") projects++;
        return passOn();
      }),
    });
    await screen.findByRole("link", { name: "Таймауты загрузки" });
    if (changed) {
      await writeFiles(app.root, { "spa/SPA-1.md": taskFile("SPA-1", { title: "Внешняя правка" }) });
      await app.emitChange();
    }
    connect.resolve();
    await act(() => app.eventsReady);
    if (changed) await screen.findByRole("link", { name: "Внешняя правка" });
    const expected = changed ? 2 : 1;
    expect(tasks).toBe(expected);
    expect(projects).toBe(expected);
  });
});

describe("живое обновление после своей правки", () => {
  it("событие о своей записи не перезапрашивает список, чужое изменение — перезапрашивает", async () => {
    const { loads, beforeRender, settled } = countTaskLoads();
    const app = await renderApp(FILES, "/", undefined, { beforeRender });
    await screen.findAllByRole("row");
    await settled();
    const before = loads.started;

    await app.user.click(screen.getByRole("checkbox", { name: "Выбрать SPA-3" }));
    const panel = screen.getByRole("region", { name: "Действия с выбранными" });
    await app.user.click(within(panel).getByRole("button", { name: "Приоритет" }));
    await app.user.click(within(panel).getByRole("button", { name: "критичный" }));
    await screen.findByText("Изменена 1 из 1");
    await settled();
    await app.emitChange([join(app.root, "spa/SPA-3.md"), join(app.root, "spa/journal.jsonl")]);

    await writeFiles(app.root, { "spa/SPA-1.md": taskFile("SPA-1", { title: "Правка агента" }) });
    await app.emitChange([join(app.root, "spa/SPA-1.md")]);

    await screen.findByRole("link", { name: "Правка агента" });
    await settled();
    expect(loads.started - before).toBe(2);
  });
});

it("обзор проекта пропускает чужую правку и показывает свою в смешанной серии", async () => {
  const files = { ...FILES, "web/project.md": projectFile("WEB") };
  const reports: string[] = [];
  const app = await renderApp(files, "/p/spa/stats", undefined, {
    beforeRender: interceptApi((path, _init, passOn) => {
      if (path.startsWith("/api/stats")) reports.push(path);
      return passOn();
    }),
  });
  await screen.findByRole("figure", { name: /открыто сейчас 2$/ });
  await app.eventsReady;
  reports.length = 0;

  await writeFiles(app.root, { "web/WEB-1.md": taskFile("WEB-1") });
  await act(() => app.emitChange([join(app.root, "web/WEB-1.md")]));
  await waitFor(() => expect(screen.getByRole("link", { name: /web/ }).closest("li")?.textContent).toContain("1"));
  expect(reports).toEqual([]);

  await writeFiles(app.root, { "spa/SPA-4.md": taskFile("SPA-4"), "web/WEB-2.md": taskFile("WEB-2") });
  await act(() => app.emitChange([join(app.root, "web/WEB-2.md"), join(app.root, "spa/SPA-4.md")]));
  await screen.findByRole("figure", { name: /открыто сейчас 3$/ });
  expect(reports.sort()).toEqual(["/api/stats/signals?project=spa", "/api/stats?project=spa"]);
});
