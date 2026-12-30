import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeGraphDb } from "../../core/code-review-graph/testing/make-graph-db";
import { loadBacklog } from "../../core/store/load";
import { settingsFilePath } from "../../core/store/settings";
import { makeGitRepo, makeTempDir, projectFile, taskFile, writeFiles } from "../../core/store/testing/temp-dirs";
import { interceptApi, renderApp, serverUnreachable } from "../testing/render-app";

const FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile("SPA-1"),
  "torg-io/project.md": projectFile("TI", [], { active: false }),
  "torg-io/TI-1.md": taskFile("TI-1"),
};

describe("боковая панель", () => {
  it("неучтённый проект остаётся в списке, но не входит в счёт области", async () => {
    await renderApp(FILES);

    const ti = (await screen.findByRole("checkbox", { name: "Учитывать проект ti в области «Проекты»" })) as HTMLInputElement;
    const list = screen.getByRole("list", { name: "Проекты" });

    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["spa", "ti"]);
    expect(ti.checked).toBe(false);
    expect(within(list).getByRole("link", { name: "ti", description: "Открытых задач: 1" })).toBeDefined();
    await waitFor(() => expect(screen.getByRole("link", { name: "Проекты" }).closest("div")?.textContent).toContain("1 задача"));
  });

  it("галочка включает проект в область", async () => {
    const { user, root } = await renderApp(FILES);

    await user.click(await screen.findByRole("checkbox", { name: "Учитывать проект ti в области «Проекты»" }));

    await waitFor(async () => expect((await loadBacklog(root)).projects.find((project) => project.id === "torg-io")?.active).toBe(true));
    await waitFor(() => expect(screen.getByRole("link", { name: "Проекты" }).closest("div")?.textContent).toContain("2 задачи"));
  });

  it("пока изменение сохраняется, галочка показывает выбор, а после сбоя возвращается к прежнему значению", async () => {
    const patch: PromiseWithResolvers<void> = Promise.withResolvers();
    const { user } = await renderApp(FILES, "/", undefined, {
      beforeRender: interceptApi(async (path, init, passOn) => {
        if (path !== "/api/projects/torg-io" || init?.method !== "PATCH") return passOn();
        await patch.promise;
        return serverUnreachable();
      }),
    });
    const checkbox = await screen.findByRole("checkbox", { name: /Учитывать проект ti/ });
    await user.click(checkbox);
    await screen.findByRole("checkbox", { name: /Учитывать проект ti/, checked: true, busy: true });
    await user.click(checkbox);
    expect(screen.getByRole("checkbox", { name: /Учитывать проект ti/, checked: true })).toBe(checkbox);
    patch.resolve();
    await screen.findByText(/Сервер беклога не отвечает/);
    expect(screen.getByRole("checkbox", { name: /Учитывать проект ti/, checked: false })).toBe(checkbox);
  });

  it("пока повтор загрузки проектов идёт, ошибка остаётся в боковой панели, а фокус — на занятой кнопке повтора", async () => {
    let retried = false;
    const { user } = await renderApp(FILES, "/", undefined, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path !== "/api/projects") return passOn();
        return retried ? new Promise<never>(() => undefined) : serverUnreachable();
      }),
    });
    const sidebar = await screen.findByRole("navigation", { name: "Навигация" });
    const retry = await within(sidebar).findByRole("button", { name: "Повторить" });

    retried = true;
    await user.click(retry);

    const retrying = await within(sidebar).findByRole("button", { name: "Повторяем…" });
    expect(retrying.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retrying);
    expect(within(sidebar).getByText(/Сервер беклога не отвечает/)).toBeDefined();
  });

  it("после удачного повтора загрузки проектов фокус переходит на «Проекты», а не теряется", async () => {
    let retried = false;
    const { user } = await renderApp(FILES, "/", undefined, {
      beforeRender: interceptApi(async (path, _init, passOn) => (path !== "/api/projects" || retried ? passOn() : serverUnreachable())),
    });
    const sidebar = await screen.findByRole("navigation", { name: "Навигация" });
    const retry = await within(sidebar).findByRole("button", { name: "Повторить" });

    retried = true;
    await user.click(retry);

    await within(sidebar).findByRole("checkbox", { name: "Учитывать проект ti в области «Проекты»" });
    await waitFor(() => expect(document.activeElement).toBe(within(sidebar).getByRole("link", { name: "Проекты" })));
  });

  it("список проектов сворачивается, заметка об охвате видна всегда", async () => {
    const { user } = await renderApp(FILES);
    await screen.findByRole("checkbox", { name: "Учитывать проект ti в области «Проекты»" });
    expect(screen.getByText(/^учтено 1 из 2 проектов/)).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Свернуть список проектов" }));

    expect(screen.queryByRole("list", { name: "Проекты" })).toBeNull();
    expect(screen.getByText("учтено 1 из 2 проектов")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Развернуть список проектов" }));

    expect(await screen.findByRole("list", { name: "Проекты" })).toBeDefined();
  });

  it("удаление проекта просит ввести его id, называет все задачи, включая закрытые, и оставляет фокус на «Проекты»", async () => {
    const deletion: PromiseWithResolvers<void> = Promise.withResolvers();
    const files = { ...FILES, "spa/SPA-2.md": taskFile("SPA-2", "status: done\nclosed: 2026-09-20T10:00:00+03:00\n") };
    const { user, root } = await renderApp(files, "/", undefined, {
      beforeRender: interceptApi(async (_path, init, passOn) => {
        if (init?.method === "DELETE") await deletion.promise;
        return passOn();
      }),
    });

    await user.click(await screen.findByRole("button", { name: "Удалить проект spa" }));
    expect(await screen.findByText(/^Задач: 2\./)).toBeDefined();

    const confirm = screen.getByRole("button", { name: "Удалить" });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");

    await user.type(screen.getByRole("textbox"), "spa");
    await user.click(confirm);
    const busy = await screen.findByRole("button", { name: "Удалить проект spa", busy: true });
    await user.click(busy);
    expect(screen.queryByRole("dialog")).toBeNull();
    deletion.resolve();

    await waitFor(async () => expect((await loadBacklog(root)).projects.map((project) => project.id)).toEqual(["torg-io"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Удалить проект spa" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Проекты" }));
  });

  it("диалог удаления считает и задачи проекта с неразобранным фронтматтером, но не чужие", async () => {
    const { user } = await renderApp({ ...FILES, "spa/SPA-2.md": "сломано", "torg-io/TI-2.md": "сломано" });

    await user.click(await screen.findByRole("button", { name: "Удалить проект spa" }));

    expect(await screen.findByText(/^Задач: 2\./)).toBeDefined();
  });

  it.each([
    { from: "/stats/code", deleted: "spa", to: "/stats/code" },
    { from: "/p/torg-io", deleted: "spa", to: "/p/torg-io" },
    { from: "/p/spa/stats/code", deleted: "spa", to: "/stats/code" },
  ])("удаление $deleted со страницы $from оставляет на $to", async ({ from, deleted, to }) => {
    const app = await renderApp(FILES, from);

    await app.user.click(await screen.findByRole("button", { name: `Удалить проект ${deleted}` }));
    await app.user.type(screen.getByRole("textbox"), deleted);
    await app.user.click(screen.getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: `Удалить проект ${deleted}` })).toBeNull());
    expect(app.route()).toBe(to);
  });

  it("на статистике обновляет счётчики без загрузки списка задач и учитывает битые файлы при удалении", async () => {
    const requests: string[] = [];
    const app = await renderApp(FILES, "/stats", undefined, {
      beforeRender: interceptApi((path, _init, passOn) => {
        requests.push(path);
        return passOn();
      }),
    });
    const scope = await screen.findByRole("link", { name: "Проекты" });
    await waitFor(() => expect(scope.closest("div")?.textContent).toContain("1 задача"));

    await writeFiles(app.root, { "spa/SPA-2.md": taskFile("SPA-2"), "spa/SPA-3.md": "broken" });
    await app.emitChange();
    await waitFor(() => expect(scope.closest("div")?.textContent).toContain("2 задачи"));
    await app.user.click(screen.getByRole("button", { name: "Удалить проект spa" }));
    expect(await screen.findByText(/^Задач: 3\./)).toBeDefined();
    expect(requests).not.toContain("/api/tasks");
  });

  it("после закрытия диалога удаления фокус возвращается на кнопку удаления", async () => {
    const { user } = await renderApp(FILES);
    const remove = await screen.findByRole("button", { name: "Удалить проект spa" });

    await user.click(remove);
    await user.click(screen.getByRole("button", { name: "Отмена" }));

    expect(document.activeElement).toBe(remove);
  });
});

describe("переключатель языка", () => {
  it("переводит интерфейс и сохраняет выбор", async () => {
    const { user, root } = await renderApp(FILES);

    await user.click(await screen.findByRole("button", { name: "EN" }));

    expect(await screen.findByRole("link", { name: "Tasks" })).toBeDefined();
    expect(document.documentElement.lang).toBe("en");
    expect(JSON.parse(await readFile(settingsFilePath(root), "utf8"))).toEqual({ language: "en" });
  });
});

describe("область «Проекты»", () => {
  it("на карточке задачи всех проектов строка «Проекты» и подсвечена, и озвучена текущей; в проекте — нет", async () => {
    const app = await renderApp(FILES, "/t/SPA-1");
    const scope = await screen.findByRole("link", { name: "Проекты" });
    expect(scope.getAttribute("aria-current")).toBe("true");

    await act(() => app.router.navigate("/p/spa"));

    await waitFor(() => expect(scope.getAttribute("aria-current")).toBeNull());
  });
});

describe("ссылка «Статистика»", () => {
  it("текущая страница только на самой статистике, на вкладке — лишь раздел", async () => {
    const app = await renderApp(FILES, "/stats");
    const stats = await screen.findByRole("link", { name: "Статистика" });
    expect(stats.getAttribute("aria-current")).toBe("page");

    await act(() => app.router.navigate("/stats/quality"));

    await waitFor(() => expect(stats.getAttribute("aria-current")).toBe("true"));
  });

  it("на статистике проекта, чей id кодируется в адресе, остаётся на вкладке и ведёт другие проекты на ту же вкладку", async () => {
    await renderApp({ ...FILES, "my proj/project.md": projectFile("MP"), "my proj/MP-1.md": taskFile("MP-1") }, "/p/my%20proj/stats/code");

    const stats = await screen.findByRole("link", { name: "Статистика" });
    const spa = await screen.findByRole("link", { name: "spa" });

    expect(stats.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("link", { name: "Задачи" }).getAttribute("aria-current")).toBeNull();
    expect(spa.getAttribute("href")).toBe("/p/spa/stats/code");
  });
});

describe("уведомление про граф кода", () => {
  async function filesWithRepos(graph: "none" | "fresh" | "stale") {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "projects/spa");
    await writeFiles(repo, { "src/a.ts": "const a = 1;\n" });
    const builtFrom = graph === "stale" ? "const a = 0;\n" : "const a = 1;\n";
    if (graph !== "none") await makeGraphDb(repo, [{ path: "src/a.ts", hash: createHash("sha256").update(builtFrom).digest("hex"), symbols: [] }]);
    return { "spa/project.md": projectFile("SPA", [repo]), "spa/SPA-1.md": taskFile("SPA-1", "source: src/a.ts:1\n") };
  }

  it("строка появляется, когда у активного проекта нет графа", async () => {
    await renderApp(await filesWithRepos("none"));

    expect(await screen.findByText(/Без графа кода: 1 проект/)).toBeTruthy();
  });

  it("граф, от которого ушли файлы задач, назван устаревшим, а не собранным", async () => {
    await renderApp(await filesWithRepos("stale"));

    expect(await screen.findByText(/Граф кода устарел: 1 проект/)).toBeTruthy();
    expect(screen.queryByText(/Без графа кода/)).toBeNull();
  });

  it("строки нет, когда граф собран и свежий у всех проектов", async () => {
    await renderApp(await filesWithRepos("fresh"));

    await screen.findByRole("list", { name: "Проекты" });
    expect(screen.queryByText(/Без графа кода|Граф кода устарел/)).toBeNull();
  });
});
