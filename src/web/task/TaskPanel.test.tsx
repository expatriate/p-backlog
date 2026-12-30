import { rm } from "node:fs/promises";
import { join } from "node:path";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { updateTask } from "../../core/store/testing/update-task";
import { projectFile, taskFile } from "../../core/store/testing/temp-dirs";
import { TEST_NOW } from "../../server/testing/test-app";
import { freezeDate } from "../testing/freeze-date";
import { openListFilters } from "../testing/task-list";
import { applyPanelStyles } from "../testing/side-panel";
import { SAVE_WAIT_BEFORE_ASKING_MS } from "../ui/use-leave-guard";
import { interceptApi, renderApp, type RenderedApp, serverUnreachable } from "../testing/render-app";

const FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile(
    "SPA-1",
    { title: "Таймауты загрузки", priority: "high", tags: "[upload]", blockedBy: "[SPA-2, SPA-99]", epic: "SPA-3" },
    "Описание\n\n## Чеклист\n- [ ] первый шаг\n- [x] второй шаг",
  ),
  "spa/SPA-2.md": taskFile("SPA-2", { title: "Блокер" }),
  "spa/SPA-3.md": taskFile("SPA-3", { title: "Эпик загрузки", type: "epic" }),
  "spa/SPA-4.md": taskFile("SPA-4", { title: "Связана", related: "[SPA-1]" }),
};

function holdFirstPatch(answerFirst: (passOn: () => Promise<Response>) => Promise<Response> = (passOn) => passOn()) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent: string[] = [];
  const beforeRender = interceptApi(async (path, init, passOn) => {
    if (init?.method !== "PATCH") return passOn();
    sent.push(path);
    if (sent.length > 1) return passOn();
    await released;
    return answerFirst(passOn);
  });
  return { beforeRender, release: () => release(), sent };
}

const alertTexts = (panel: HTMLElement) =>
  within(panel)
    .queryAllByRole("alert")
    .map((alert) => alert.textContent);

const CLOSED_FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile("SPA-1", {
    title: "Таймауты загрузки",
    status: "done",
    closed: "2026-09-16T12:00:00Z",
    resolution: "fixed",
    reason: "Исправлено в a1b2c3d",
  }),
};

describe("карточка закрытой задачи", () => {
  it("показывает причину и отсчёт до удаления, «Вернуть в беклог» снимает закрытие в файле", async () => {
    freezeDate("2026-09-18T12:00:00Z");
    const app = await renderApp(CLOSED_FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByText(/исправлено — Исправлено в a1b2c3d/)).toBeDefined();
    expect(within(panel).getByText("удалится через 5 дн.").closest("[title]")?.getAttribute("title")).toBe("удалится 23.09");

    await app.user.click(within(panel).getByRole("button", { name: "Вернуть в беклог" }));

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).status).toBe("backlog"));
    const reopened = await app.taskOnDisk("SPA-1");
    expect([reopened.closed, reopened.resolution, reopened.reason]).toEqual([undefined, undefined, undefined]);
  });

  it.each([
    { reason: "нет", fields: {} },
    { reason: "из пробелов", fields: { reason: '"  "' } },
  ])("без даты закрытия, причина в файле $reason — карточка называет пропуск, а не оставляет пустое место", async ({ fields }) => {
    await renderApp({ "spa/project.md": projectFile("SPA"), "spa/SPA-1.md": taskFile("SPA-1", { status: "done", resolution: "fixed", ...fields }) }, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByText("Закрыта, дата не записана · исправлено — причина не записана")).toBeDefined();
  });

  it("в последние сутки вместо дней пишет «сегодня»", async () => {
    freezeDate("2026-09-23T06:00:00Z");
    await renderApp(CLOSED_FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByText("удалится сегодня")).toBeDefined();
  });

  it("срок удаления прошёл, а задача на месте — «удаление задержано», а не «сегодня»", async () => {
    freezeDate("2026-09-30T12:00:00Z");
    await renderApp(CLOSED_FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByText("удаление задержано")).toBeDefined();
    expect(within(panel).queryByText("удалится сегодня")).toBeNull();
  });
});

describe("карточка задачи", () => {
  it("показывает поля, связи, прогресс и предупреждения", async () => {
    await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByRole("textbox", { name: "Название задачи" })).toHaveProperty("value", "Таймауты загрузки");
    expect(within(panel).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
    expect(within(panel).getByText("SPA-99 не найдена")).toBeDefined();
    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    expect(within(blockedBy).getByText("Блокер")).toBeDefined();
    expect(within(blockedBy).getByText("не найдена")).toBeDefined();
    expect(within(panel).getByRole("heading", { level: 2, name: "Ссылаются как на связанную" })).toBeDefined();
    expect(within(panel).getByRole("heading", { level: 2, name: "Блокируется" })).toBeDefined();
  });

  it("ID в шапке карточки отмечен тоном эпика задачи", async () => {
    await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    expect(within(panel).getByText("SPA-1", { selector: "header *" }).getAttribute("data-epic-tone")).toBe("1");
  });

  it("связанные задачи — ссылки на их карточки, ненайденная — просто текст", async () => {
    await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    expect(within(blockedBy).getByRole("link", { name: "Блокер" }).getAttribute("href")).toBe("/p/spa/t/SPA-2");
    expect(within(blockedBy).getAllByRole("link")).toHaveLength(1);
    const referrers = within(panel).getByRole("region", { name: "Ссылаются как на связанную" });
    expect(within(referrers).getByRole("link", { name: "Связана" }).getAttribute("href")).toBe("/p/spa/t/SPA-4");
  });

  it("поле «Эпик» подсказывает только эпики", async () => {
    await renderApp(FILES, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    const listId = within(panel).getByRole("combobox", { name: "Эпик" }).getAttribute("list") ?? "";
    const options = [...(document.getElementById(listId)?.querySelectorAll("option") ?? [])].map((option) => option.value);
    expect(options).toEqual(["SPA-3"]);
  });

  it("подсказки блокеров и связей не предлагают саму задачу", async () => {
    await renderApp(FILES, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    const listId = within(panel).getByRole("combobox", { name: "Добавить в «Блокируется»" }).getAttribute("list") ?? "";
    const options = [...(document.getElementById(listId)?.querySelectorAll("option") ?? [])].map((option) => option.value);
    expect(options).not.toContain("SPA-2");
    expect(options).toContain("SPA-1");
  });

  it("Esc в поле не закрывает карточку, а сохраняет правку", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.type(within(panel).getByRole("textbox", { name: "Название задачи" }), " и повторы");
    await app.user.keyboard("{Escape}");

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки и повторы"));
    expect(screen.getByRole("complementary", { name: "Задача SPA-1" })).toBeDefined();
  });

  it("в узком окне тап по фону с правкой в поле закрывает карточку и сохраняет правку без вопроса", async () => {
    applyPanelStyles("narrow");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.type(within(panel).getByRole("textbox", { name: "Название задачи" }), " и повторы");
    await app.user.pointer({ keys: "[MouseLeft]", target: document.body });

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect(confirm).not.toHaveBeenCalled();
    expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки и повторы");
  });

  it("Enter в названии сохраняет его", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.type(title, " снова");
    fireEvent.keyDown(title, { key: "Enter", isComposing: true });
    expect(document.activeElement).toBe(title);
    await app.user.keyboard("{Enter}");

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки снова"));
  });

  it("закрывается по Esc и возвращает на список", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Задача SPA-1" })).toBeNull());
    expect(app.route()).toBe("/p/spa");
  });

  it("смена статуса сохраняется в файл задачи", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Статус" }), "in-progress");

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).status).toBe("in-progress"));
  });

  it("браузер без сети: правка всё равно уходит на локальный сервер, а не встаёт на паузу", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    onlineManager.setOnline(false);
    onTestFinished(() => onlineManager.setOnline(true));

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Статус" }), "in-progress");

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).status).toBe("in-progress"));
  });

  it("категория выбирается и убирается в карточке", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const select = within(panel).getByRole("combobox", { name: "Категория" });

    await app.user.selectOptions(select, "couplers");
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).category).toBe("couplers"));

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Категория" }), "");
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).category).toBeUndefined());
  });

  it("клик по пункту чеклиста переключает его в файле и двигает прогресс", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.click(within(panel).getByRole("checkbox", { name: "первый шаг" }));

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("- [x] первый шаг"));
    await waitFor(() => expect(within(panel).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100"));
  });

  it("чеклист с пустыми строками между пунктами — у пункта один чекбокс, абзац под пунктом не входит в его имя", async () => {
    const looseChecklist = "- [ ] первый шаг\n\n  подробности шага\n\n- [x] второй шаг";
    await renderApp({ ...FILES, "spa/SPA-2.md": taskFile("SPA-2", { title: "Блокер" }, looseChecklist) }, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    expect(within(panel).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(panel).getByRole("checkbox", { name: "первый шаг" })).toHaveProperty("checked", false);
    expect(within(panel).getByRole("checkbox", { name: "второй шаг" })).toHaveProperty("checked", true);
  });

  it("вложенный чеклист и блок кода под пунктом не входят в имя его чекбокса", async () => {
    const nestedChecklist = "- [ ] родитель\n  - [ ] вложенный\n- [ ] с `примером`\n  ```\n  npm test\n  ```\n  подробности примера";
    await renderApp({ ...FILES, "spa/SPA-2.md": taskFile("SPA-2", { title: "Блокер" }, nestedChecklist) }, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    expect(within(panel).getAllByRole("checkbox")).toHaveLength(3);
    for (const name of ["родитель", "вложенный", "с примером"]) expect(within(panel).getByRole("checkbox", { name })).toBeDefined();
    expect(within(panel).getByText("npm test").closest("label")).toBeNull();
    expect(within(panel).getByText("подробности примера").closest("label")).toBeNull();
  });

  it("чекбокс сохраняет доступное имя, когда Markdown превращает текст пункта в заголовок", async () => {
    const checklist = "- [ ] родитель\n  -----\n  подробности";
    await renderApp({ ...FILES, "spa/SPA-2.md": taskFile("SPA-2", { title: "Блокер" }, checklist) }, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    expect(within(panel).getByRole("checkbox", { name: "родитель" })).toHaveProperty("checked", false);
    expect(within(panel).getByText("подробности").closest("label")).toBeNull();
  });

  describe("ссылки в описании", () => {
    const withBody = (body: string) => ({ ...FILES, "spa/SPA-1.md": taskFile("SPA-1", { title: "Таймауты загрузки" }, body) });

    it("внешняя открывается в новой вкладке, путь веба ведёт роутером на карточку", async () => {
      const app = await renderApp(withBody("[сайт](https://example.com/a) и [блокер](/p/spa/t/SPA-2)"), "/p/spa/t/SPA-1");
      const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

      const site = within(panel).getByRole("link", { name: "сайт" });
      expect([site.getAttribute("href"), site.getAttribute("target"), site.getAttribute("rel")]).toEqual(["https://example.com/a", "_blank", "noreferrer"]);

      await app.user.click(within(panel).getByRole("link", { name: "блокер" }));
      expect(await screen.findByRole("complementary", { name: "Задача SPA-2" })).toBeDefined();
      expect(app.route()).toBe("/p/spa/t/SPA-2");
    });

    it("называет сноски и обратную ссылку на языке карточки", async () => {
      await renderApp(withBody("Текст[^1]\n\n[^1]: Примечание"), "/p/spa/t/SPA-1");
      const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
      expect(panel.querySelector("#user-content-fn-1")?.textContent).toContain("Примечание");
      expect(within(panel).getByRole("heading", { name: "Сноски" }).classList.contains("visually-hidden")).toBe(true);
      expect(within(panel).getByRole("link", { name: "Вернуться к сноске 1" }).getAttribute("href")).toBe("#user-content-fnref-1");
    });

    it("путь веба на несуществующий адрес — «Страница не найдена», фокус на её заголовке", async () => {
      const app = await renderApp(withBody("[старый адрес](/tasks)"), "/p/spa/t/SPA-1");
      const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

      await app.user.click(within(panel).getByRole("link", { name: "старый адрес" }));

      expect(document.activeElement).toBe(await screen.findByRole("heading", { level: 1, name: "Страница не найдена" }));
    });

    it.each([
      { kind: "якорь", href: "#user-content-fn-1" },
      { kind: "mailto:", href: "mailto:dev@example.com" },
    ])("$kind — обычная ссылка без новой вкладки", async ({ href }) => {
      await renderApp(withBody(`Смотри [x.ts](${href})`), "/p/spa/t/SPA-1");
      const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

      const link = within(panel).getByRole("link", { name: "x.ts" });
      expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual([href, null]);
    });

    it.each([
      { kind: "относительная", link: "[x.ts](src/web/x.ts)" },
      { kind: "javascript:", link: "[x.ts](javascript:alert(1))" },
      { kind: "чужой хост через //", link: "[x.ts](//evil.host/x)" },
    ])("$kind — текст, а не ссылка", async ({ link }) => {
      await renderApp(withBody(`Смотри ${link}`), "/p/spa/t/SPA-1");
      const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

      expect(within(panel).getByText("Смотри x.ts")).toBeDefined();
      expect(within(panel).queryByRole("link", { name: "x.ts" })).toBeNull();
    });
  });

  it("после сохранения не перебрасывает фокус на сам ящик", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.click(within(panel).getByRole("checkbox", { name: "первый шаг" }));

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("- [x] первый шаг"));
    expect(document.activeElement).not.toBe(panel);
  });

  it("после переключения пункта с клавиатуры фокус остаётся на нём", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const item = within(panel).getByRole("checkbox", { name: "первый шаг" });

    item.focus();
    await app.user.keyboard(" ");

    await waitFor(() => expect(within(panel).getByRole("checkbox", { name: "первый шаг" })).toHaveProperty("checked", true));
    expect(document.activeElement).toBe(within(panel).getByRole("checkbox", { name: "первый шаг" }));
  });

  it("правка тегов и названия уходит на сервер по потере фокуса", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.clear(title);
    await app.user.type(title, "Новое название");
    await app.user.tab();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe("Новое название"));

    const tags = within(panel).getByRole("textbox", { name: "Теги через запятую" });
    await app.user.clear(tags);
    await app.user.type(tags, "Upload, Network");
    await app.user.tab();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).tags).toEqual(["upload", "network"]));
    await waitFor(() => expect(tags).toHaveProperty("value", "upload, network"));
  });

  it("неизвестный и неэпический ID показывают ошибку рядом с полем и не уходят на сервер", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    const epic = within(panel).getByRole("combobox", { name: "Эпик" });
    await app.user.type(epic, "SPA-1");
    await app.user.tab();

    const error = await within(panel).findByRole("alert");
    expect(error.textContent).toBe("SPA-1 не является эпиком");
    expect(within(panel).getByRole("combobox", { name: "Эпик" })).toBe(epic);
    expect(epic.getAttribute("aria-invalid")).toBe("true");
    expect(epic.getAttribute("aria-describedby")).toBe(error.id);
    expect((await app.taskOnDisk("SPA-2")).epic).toBeUndefined();
  });

  it.each([
    { id: "SPA-2", epic: "SPA-2", message: "задача не может быть своим эпиком" },
    { id: "SPA-3", epic: "SPA-5", message: "эпик не может входить в другой эпик" },
  ])("$id с эпиком $epic отклоняется у поля, как на сервере", async ({ id, epic, message }) => {
    const files = { ...FILES, "spa/SPA-5.md": taskFile("SPA-5", { title: "Другой эпик", type: "epic" }) };
    const sentMethods: string[] = [];
    const app = await renderApp(files, `/p/spa/t/${id}`, undefined, {
      beforeRender: interceptApi(async (_path, init, passOn) => {
        sentMethods.push(init?.method ?? "GET");
        return await passOn();
      }),
    });
    const panel = await screen.findByRole("complementary", { name: `Задача ${id}` });

    const field = within(panel).getByRole("combobox", { name: "Эпик" });
    await app.user.type(field, epic);
    await app.user.tab();

    const error = await within(panel).findByRole("alert");
    expect(error.textContent).toBe(message);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(sentMethods).not.toContain("PATCH");
  });
});

describe("связи и название: ошибки у поля", () => {
  it("набранный, но не добавленный ID в поле связей не даёт молча закрыть карточку", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.type(within(panel).getByRole("combobox", { name: "Добавить в «Связанные»" }), "SPA-2");
    await closeCard(app, panel);

    expect(confirm).toHaveBeenCalledWith("Уйти, не сохранив правку поля?");
    expect(app.route()).toBe("/p/spa/t/SPA-1");
  });

  it("ID не по формату и повтор объясняются под полем «Добавить» и не уходят на сервер", async () => {
    const patches = holdFirstPatch();
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const blockedBy = within(await screen.findByRole("complementary", { name: "Задача SPA-1" })).getByRole("region", { name: "Блокируется" });
    const field = within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" });

    await app.user.type(field, "12{Enter}");

    expect(within(blockedBy).getByRole("alert").textContent).toBe("Введите ID задачи, например SPA-12");
    expect(field).toHaveProperty("value", "12");
    expect(field.getAttribute("aria-invalid")).toBe("true");

    await app.user.clear(field);
    await app.user.type(field, " spa-2 ");
    await app.user.click(within(blockedBy).getByRole("button", { name: "Добавить" }));

    expect(within(blockedBy).getByRole("alert").textContent).toBe("SPA-2 уже в списке");
    expect(field).toHaveProperty("value", "");
    expect(patches.sent).toEqual([]);
  });

  it("отказ сервера добавить связь показан у поля, введённый ID остаётся", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });
    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    const field = within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" });

    await app.user.type(field, "SPA-1{Enter}");

    expect((await within(blockedBy).findByRole("alert")).textContent).toContain("цикл блокеров");
    expect(field).toHaveProperty("value", "SPA-1");
    expect(within(panel).getAllByRole("alert")).toHaveLength(1);
  });

  it("конфликт версий при добавлении связи показан в карточке, а не у поля", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-2", undefined, {
      beforeRender: interceptApi(async (_path, init, passOn) => (init?.method === "PATCH" ? Response.json({ errors: ["version conflict"] }, { status: 409 }) : passOn())),
    });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });
    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    const field = within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" });

    await app.user.type(field, "SPA-4{Enter}");

    await waitFor(() => expect(alertTexts(panel)).toEqual(["Задача изменилась на диске, показана актуальная версия. Повторите правку."]));
    expect(within(blockedBy).queryByRole("alert")).toBeNull();
    expect(field).toHaveProperty("value", "SPA-4");
  });

  it("отказ сервера у поля связей переживает сохранение другого поля и уходит, когда ввод правят", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-2");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });
    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    const field = within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" });

    await app.user.type(field, "SPA-1{Enter}");
    expect((await within(blockedBy).findByRole("alert")).textContent).toContain("цикл блокеров");

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");
    await waitFor(async () => expect((await app.taskOnDisk("SPA-2")).priority).toBe("critical"));
    expect(within(blockedBy).getByRole("alert").textContent).toContain("цикл блокеров");

    await app.user.clear(field);
    await app.user.type(field, "SPA-4");

    expect(within(blockedBy).queryByRole("alert")).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBe("false");
  });

  it("сообщение о повторе уходит, когда этот ID убрали из списка", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const blockedBy = within(await screen.findByRole("complementary", { name: "Задача SPA-1" })).getByRole("region", { name: "Блокируется" });

    await app.user.type(within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" }), "SPA-2{Enter}");
    expect(within(blockedBy).getByRole("alert").textContent).toBe("SPA-2 уже в списке");

    await app.user.click(within(blockedBy).getByRole("button", { name: "Убрать SPA-2" }));

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).blockedBy).toEqual(["SPA-99"]));
    await waitFor(() => expect(within(blockedBy).queryByRole("alert")).toBeNull());
  });

  it("стёртое название возвращается и не уходит на сервер", async () => {
    const patches = holdFirstPatch();
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const title = within(await screen.findByRole("complementary", { name: "Задача SPA-1" })).getByRole("textbox", { name: "Название задачи" });

    await app.user.clear(title);
    await app.user.type(title, "   ");
    await app.user.tab();

    expect(title).toHaveProperty("value", "Таймауты загрузки");
    expect(patches.sent).toEqual([]);
  });
});

describe("правка агента, пока поле в фокусе", () => {
  const AGENT_FILES = { ...FILES, "spa/SPA-5.md": taskFile("SPA-5", { title: "Эпик агента", type: "epic" }) };
  const AGENT_CHANGES = { title: "Название от агента", tags: ["agent"], epic: "SPA-5" };

  async function agentEdits(app: RenderedApp) {
    await updateTask(app.root, { id: "SPA-1", changes: AGENT_CHANGES, now: TEST_NOW, via: "cli" });
    await app.emitChange();
    await screen.findByRole("link", { name: AGENT_CHANGES.title });
  }

  it.each([
    { field: "Название задачи", role: "textbox", agentValue: "Название от агента" },
    { field: "Теги через запятую", role: "textbox", agentValue: "agent" },
    { field: "Эпик", role: "combobox", agentValue: "SPA-5" },
  ] as const)("поле «$field», в котором только стоял фокус, не откатывает правку агента при уходе из него", async ({ field, role, agentValue }) => {
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.click(within(panel).getByRole(role, { name: field }));
    await agentEdits(app);
    await app.user.click(within(panel).getByRole("combobox", { name: "Статус" }));

    await waitFor(() => expect(within(panel).getByRole(role, { name: field })).toHaveProperty("value", agentValue));
    const onDisk = await app.taskOnDisk("SPA-1");
    expect({ title: onDisk.title, tags: onDisk.tags, epic: onDisk.epic }).toEqual(AGENT_CHANGES);
  });

  it("своя правка поверх правки агента не записывается молча: сперва предупреждение, повторный уход из поля записывает", async () => {
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });

    await app.user.type(title, " и повторы");
    await agentEdits(app);
    await app.user.tab();

    expect((await within(panel).findByRole("alert")).textContent).toContain("изменилось на диске");
    expect(title).toHaveProperty("value", "Таймауты загрузки и повторы");
    expect((await app.taskOnDisk("SPA-1")).title).toBe(AGENT_CHANGES.title);

    await app.user.click(title);
    await app.user.tab();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки и повторы"));
    expect((await app.taskOnDisk("SPA-1")).tags).toEqual(AGENT_CHANGES.tags);
  });

  const MINE = "Таймауты загрузки и повторы";
  const CONFLICT = "изменилось на диске";

  async function conflictOnTitle(app: RenderedApp) {
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.type(title, " и повторы");
    await agentEdits(app);
    await app.user.tab();
    expect((await within(panel).findByRole("alert")).textContent).toContain(CONFLICT);
    return { panel, title };
  }

  it("новая правка агента после конфликта не заменяет свой текст молча: он остаётся, предупреждение тоже", async () => {
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1");
    const { panel, title } = await conflictOnTitle(app);

    await updateTask(app.root, { id: "SPA-1", changes: { title: "Агент ещё раз" }, now: TEST_NOW, via: "cli" });
    await app.emitChange();
    await screen.findByRole("link", { name: "Агент ещё раз" });

    expect(title).toHaveProperty("value", MINE);
    expect(alertTexts(panel).join()).toContain(CONFLICT);
  });

  it("незаписанный после конфликта текст переживает сохранение другого поля и не даёт молча закрыть карточку", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1");
    const { panel, title } = await conflictOnTitle(app);

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).priority).toBe("critical"));
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));
    expect(alertTexts(panel).join()).toContain(CONFLICT);

    await app.user.click(within(panel).getByRole("button", { name: "Закрыть" }));

    expect(confirm).toHaveBeenCalledWith("Уйти, не сохранив правку поля?");
    expect(screen.getByRole("complementary", { name: "Задача SPA-1" })).toBeDefined();
    expect(title).toHaveProperty("value", MINE);
    expect((await app.taskOnDisk("SPA-1")).title).toBe(AGENT_CHANGES.title);
  });

  it.each([
    { how: "вписать версию агента", edit: (app: RenderedApp, title: HTMLElement) => app.user.type(title, `{Control>}a{/Control}${AGENT_CHANGES.title}`) },
    { how: "стереть поле", edit: (app: RenderedApp, title: HTMLElement) => app.user.clear(title) },
  ])("после конфликта «$how» принимает версию с диска и снимает предупреждение", async ({ edit }) => {
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1");
    const { panel, title } = await conflictOnTitle(app);

    await app.user.click(title);
    await edit(app, title);
    await app.user.tab();

    await waitFor(() => expect(title).toHaveProperty("value", AGENT_CHANGES.title));
    expect(alertTexts(panel).join()).not.toContain(CONFLICT);
  });

  it("правка, которую не удалось записать, не заменяется молча правкой агента", async () => {
    let failNextPatch = true;
    const app = await renderApp(AGENT_FILES, "/p/spa/t/SPA-1", undefined, {
      beforeRender: interceptApi(async (_path, init, passOn) => {
        if (init?.method !== "PATCH" || !failNextPatch) return passOn();
        failNextPatch = false;
        return serverUnreachable();
      }),
    });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.type(title, " и повторы");
    await app.user.tab();
    await waitFor(() => expect(alertTexts(panel)).not.toEqual([]));

    await app.user.click(title);
    await agentEdits(app);
    await app.user.tab();

    await waitFor(() => expect(alertTexts(panel).join()).toContain(CONFLICT));
    expect(title).toHaveProperty("value", MINE);
    expect((await app.taskOnDisk("SPA-1")).title).toBe(AGENT_CHANGES.title);
  });
});

describe("сервер не принял сохранение", () => {
  const failPatches = (answer: () => Promise<Response>) => interceptApi(async (_path, init, passOn) => (init?.method === "PATCH" ? answer() : passOn()));

  it.each([
    { reason: "сервер недоступен", answer: serverUnreachable, text: "Сервер беклога не отвечает. Запустите его: backlog serve" },
    { reason: "ошибка 500 без текста", answer: async () => Response.json({}, { status: 500 }), text: "Сервер вернул ошибку 500" },
  ])("$reason — карточка и поле связей объясняют это по-русски", async ({ answer, text }) => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-2", undefined, { beforeRender: failPatches(answer) });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-2" });

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");
    expect((await within(panel).findByRole("alert")).textContent).toContain(text);

    const blockedBy = within(panel).getByRole("region", { name: "Блокируется" });
    await app.user.type(within(blockedBy).getByRole("combobox", { name: "Добавить в «Блокируется»" }), "SPA-4{Enter}");
    expect((await within(blockedBy).findByRole("alert")).textContent).toContain(text);
    expect(panel.textContent).not.toContain("backlog api error");
  });
});

describe("ошибка несохранённого поля", () => {
  const NOT_SAVED = "Поле «Название задачи» не сохранено";

  async function failTitleSaves(failures: number) {
    let failuresLeft = failures;
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, {
      beforeRender: interceptApi(async (_path, init, passOn) => {
        if (init?.method !== "PATCH" || failuresLeft === 0) return passOn();
        failuresLeft -= 1;
        return serverUnreachable();
      }),
    });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.type(title, " и повторы");
    await app.user.tab();
    await waitFor(() => expect(alertTexts(panel).join()).toContain(NOT_SAVED));
    return { app, panel, title };
  }

  it("остаётся, пока сохраняются и падают другие поля, и уходит, когда название записано", async () => {
    const { app, panel, title } = await failTitleSaves(2);

    await pickPriority(app, panel, "low");
    await waitFor(() => expect(alertTexts(panel).join()).toContain("Сервер беклога не отвечает"));
    await pickPriority(app, panel, "critical");
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).priority).toBe("critical"));
    expect(alertTexts(panel).join()).toContain(NOT_SAVED);
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));

    await app.user.click(title);
    await app.user.tab();
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки и повторы"));
    await waitFor(() => expect(alertTexts(panel)).toEqual([]));
  });

  it("задачи больше нет — остаётся только это предупреждение, без совета повторить", async () => {
    const { app, panel } = await failTitleSaves(1);

    await rm(join(app.root, "spa/SPA-1.md"));
    await app.emitChange();

    await waitFor(() => expect(alertTexts(panel)).toEqual(["Задачи SPA-1 больше нет в беклоге: её удалили или перенесли."]));
  });

  it("уходит, когда название вернули к записанному", async () => {
    const { app, panel, title } = await failTitleSaves(1);

    await app.user.clear(title);
    await app.user.type(title, "Таймауты загрузки");
    await app.user.tab();

    await waitFor(() => expect(alertTexts(panel).join()).not.toContain(NOT_SAVED));
  });
});

const pickPriority = (app: RenderedApp, panel: HTMLElement, priority: string) => app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), priority);

async function openHeldCard({ confirmLeave }: { confirmLeave: boolean }, answerFirst?: Parameters<typeof holdFirstPatch>[0]) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(confirmLeave);
  const patch = holdFirstPatch(answerFirst);
  const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patch.beforeRender });
  const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
  return { app, panel, confirm, patch };
}

async function closeCard(app: RenderedApp, panel: HTMLElement) {
  await app.user.click(within(panel).getByRole("button", { name: "Закрыть" }));
  expect(app.route()).toBe("/p/spa/t/SPA-1");
}

describe("правка поля, пока её сохранение в полёте", () => {
  const LEAVE = "Уйти, не сохранив правку поля?";
  const EDITED = "Таймауты загрузки и повторы";

  async function saveTitleAndHold(answerFirst?: Parameters<typeof holdFirstPatch>[0]) {
    const { app, panel, confirm, patch } = await openHeldCard({ confirmLeave: false }, answerFirst);
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });
    await app.user.type(title, " и повторы");
    await app.user.tab();
    return { app, panel, title, confirm, patch };
  }

  it("сбой сохранения оставляет карточку открытой с ошибкой и правкой и спрашивает, уходить ли", async () => {
    const { app, panel, title, confirm, patch } = await saveTitleAndHold(async () => Response.json({}, { status: 500 }));

    await closeCard(app, panel);
    patch.release();

    await waitFor(() => expect(alertTexts(panel).join()).toContain("Сервер вернул ошибку 500"));
    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(app.route()).toBe("/p/spa/t/SPA-1");
    expect(title).toHaveProperty("value", EDITED);
  });

  it("удачное сохранение закрывает карточку без вопросов", async () => {
    const { app, panel, confirm, patch } = await saveTitleAndHold();

    await closeCard(app, panel);
    patch.release();

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect(confirm).not.toHaveBeenCalled();
    expect((await app.taskOnDisk("SPA-1")).title).toBe(EDITED);
  });

  it("правка агента, пришедшая во время сохранения, не закрывает карточку молча и не подменяет свой текст", async () => {
    const { app, panel, title, confirm, patch } = await saveTitleAndHold();

    await closeCard(app, panel);
    await updateTask(app.root, { id: "SPA-1", changes: { title: "Название от агента" }, now: TEST_NOW, via: "cli" });
    await app.emitChange();
    await screen.findByRole("link", { name: "Название от агента" });
    patch.release();

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(LEAVE));
    expect(app.route()).toBe("/p/spa/t/SPA-1");
    expect(title).toHaveProperty("value", EDITED);
  });

  it("правку, возвращённую к исходной до ответа сервера, тоже записывает, и только потом закрывает", async () => {
    const { app, panel, title, confirm, patch } = await saveTitleAndHold();

    await app.user.type(title, "{Control>}a{/Control}Таймауты загрузки");
    await app.user.tab();
    await closeCard(app, panel);
    patch.release();

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect(confirm).not.toHaveBeenCalled();
    expect((await app.taskOnDisk("SPA-1")).title).toBe("Таймауты загрузки");
  });

  it("вторая своя правка до ответа на первую уходит на сервер и не выдаётся за правку агента", async () => {
    const { app, panel, title, patch } = await saveTitleAndHold();

    await app.user.type(title, " и ретраи");
    await app.user.tab();
    patch.release();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).title).toBe(`${EDITED} и ретраи`));
    expect(within(panel).queryByRole("alert")).toBeNull();
  });
});

describe("закрытие карточки, пока сохраняется не поле-черновик", () => {
  it("смена приоритета упала, пока карточку закрывали, — карточка остаётся открытой с ошибкой", async () => {
    const { app, panel, patch } = await openHeldCard({ confirmLeave: true }, async () => Response.json({}, { status: 500 }));
    const priority = within(panel).getByRole("combobox", { name: "Приоритет" });
    await app.user.selectOptions(priority, "low");
    expect(priority).toHaveProperty("value", "low");

    await closeCard(app, panel);
    patch.release();

    await waitFor(() => expect(alertTexts(panel).join()).toContain("Сервер вернул ошибку 500"));
    expect(app.route()).toBe("/p/spa/t/SPA-1");
    expect(priority).toHaveProperty("value", "high");
  });

  it("смена приоритета записалась — карточка закрывается сама, без вопросов", async () => {
    const { app, panel, confirm, patch } = await openHeldCard({ confirmLeave: true });
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "low");

    await closeCard(app, panel);
    patch.release();

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect(confirm).not.toHaveBeenCalled();
    expect((await app.taskOnDisk("SPA-1")).priority).toBe("low");
  });

  it("описание в сохранении — карточка ждёт ответа, а не спрашивает, уходить ли без него", async () => {
    const { app, panel, confirm, patch } = await openHeldCard({ confirmLeave: false });
    await app.user.click(within(panel).getByRole("button", { name: "Редактировать описание" }));
    await app.user.type(within(panel).getByRole("textbox", { name: "Описание задачи" }), " дописано");
    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));

    await closeCard(app, panel);
    expect(confirm).not.toHaveBeenCalled();
    patch.release();

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect(confirm).not.toHaveBeenCalled();
    expect((await app.taskOnDisk("SPA-1")).body).toContain("дописано");
  });

  describe("сервер не отвечает на сохранение", () => {
    const STILL_SAVING = "Сервер всё ещё не ответил на сохранение. Если уйти сейчас и запись не пройдёт, изменения потеряются, а сообщения об ошибке вы не увидите. Всё равно уйти?";
    const wait = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });

    async function closeWhileHung(confirmLeave: boolean) {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const opened = await openHeldCard({ confirmLeave });
      await pickPriority(opened.app, opened.panel, "low");
      await closeCard(opened.app, opened.panel);
      return opened;
    }

    it("после ожидания спрашивает, уходить ли, не дожидаясь, и по согласию закрывает карточку", async () => {
      const { app, confirm } = await closeWhileHung(true);
      wait(SAVE_WAIT_BEFORE_ASKING_MS);

      expect(confirm).toHaveBeenCalledWith(STILL_SAVING);
      await waitFor(() => expect(app.route()).toBe("/p/spa"));
    });

    it("отказ уходить оставляет карточку, и поздний ответ сервера её не закрывает", async () => {
      const { app, panel, confirm, patch } = await closeWhileHung(false);
      wait(SAVE_WAIT_BEFORE_ASKING_MS);

      expect(confirm).toHaveBeenCalledWith(STILL_SAVING);
      patch.release();

      await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));
      expect(app.route()).toBe("/p/spa/t/SPA-1");
    });

    it("повторное «Закрыть» во время ожидания не откладывает вопрос", async () => {
      const { app, panel, confirm } = await closeWhileHung(false);
      wait(SAVE_WAIT_BEFORE_ASKING_MS - 1_000);
      await closeCard(app, panel);
      wait(1_000);

      expect(confirm).toHaveBeenCalledWith(STILL_SAVING);
    });

    it("ответ пришёл раньше срока — карточка закрыта, и вопрос потом не всплывает", async () => {
      const { app, confirm, patch } = await closeWhileHung(true);
      patch.release();
      await waitFor(() => expect(app.route()).toBe("/p/spa"));
      wait(SAVE_WAIT_BEFORE_ASKING_MS);

      expect(confirm).not.toHaveBeenCalled();
    });

    it("добавленный ID ещё сохраняется — после ожидания спрашивает о сервере, а не о несохранённой правке поля", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const { app, panel, confirm } = await openHeldCard({ confirmLeave: false });
      await app.user.type(within(panel).getByRole("combobox", { name: "Добавить в «Связанные»" }), "SPA-2{Enter}");
      await closeCard(app, panel);
      wait(SAVE_WAIT_BEFORE_ASKING_MS);

      expect(confirm).toHaveBeenCalledWith(STILL_SAVING);
    });

    it("открытый черновик описания — после ожидания спрашивает о нём, а не о сервере", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const { app, panel, confirm } = await openHeldCard({ confirmLeave: false });
      await app.user.click(within(panel).getByRole("button", { name: "Редактировать описание" }));
      await app.user.type(within(panel).getByRole("textbox", { name: "Описание задачи" }), " дописано");
      await pickPriority(app, panel, "low");
      await closeCard(app, panel);
      wait(SAVE_WAIT_BEFORE_ASKING_MS);

      expect(confirm.mock.calls).toEqual([["Уйти без сохранения описания?"]]);
    });
  });

  it("прежний сбой, уже показанный, не держит карточку, когда следующее сохранение записалось", async () => {
    const { promise: released, resolve: release }: PromiseWithResolvers<void> = Promise.withResolvers();
    let patches = 0;
    const beforeRender = interceptApi(async (_path, init, passOn) => {
      if (init?.method !== "PATCH") return passOn();
      patches += 1;
      if (patches === 1) return Response.json({}, { status: 500 });
      await released;
      return passOn();
    });
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    const priority = within(panel).getByRole("combobox", { name: "Приоритет" });
    await app.user.selectOptions(priority, "low");
    await waitFor(() => expect(alertTexts(panel).join()).toContain("Сервер вернул ошибку 500"));
    await app.user.selectOptions(priority, "critical");

    await closeCard(app, panel);
    release();

    await waitFor(() => expect(app.route()).toBe("/p/spa"));
    expect((await app.taskOnDisk("SPA-1")).priority).toBe("critical");
  });
});

describe("сохранения карточки идут по очереди", () => {
  it("конфликт версий, в котором на диске уже стоит своя правка, — сохранено, а не ошибка: так кончается повтор записи, дошедшей после таймаута", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    await updateTask(app.root, { id: "SPA-1", changes: { priority: "low", tags: ["agent"] }, now: TEST_NOW, via: "cli" });

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "low");

    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));
    expect(alertTexts(panel)).toEqual([]);
  });

  it("сбой первого сохранения и успех второго — «Сохранено» не стоит рядом с ошибкой первого", async () => {
    const patches = holdFirstPatch(async () => Response.json({}, { status: 500 }));
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Статус" }), "in-progress");
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "low");

    patches.release();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).priority).toBe("low"));
    await waitFor(() => expect(within(panel).getByRole("status").textContent).not.toBe("Сохраняем…"));
    expect(alertTexts(panel).join()).toContain("Сервер вернул ошибку 500");
    expect(within(panel).getByRole("status").textContent).toBe("");
  });

  it.each([
    ["Чеклист", "Чеклист", "- [ ] добавленный шаг\n"],
    ["API", "UI", ""],
  ])("при изменении раздела %s ожидающая правка не переключает чужой пункт", async (before, after, insert) => {
    const patches = holdFirstPatch();
    const app = await renderApp({ ...FILES, "spa/SPA-1.md": FILES["spa/SPA-1.md"].replace("## Чеклист", "## " + before) }, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "low");
    await app.user.click(within(panel).getByRole("checkbox", { name: "первый шаг" }));

    const body = (await app.taskOnDisk("SPA-1")).body.replace("## " + before + "\n", "## " + after + "\n" + insert);
    await updateTask(app.root, { id: "SPA-1", changes: { body, priority: "low" }, now: TEST_NOW, via: "cli" });
    patches.release();

    await waitFor(() => expect(alertTexts(panel).join()).toContain("Задача изменилась на диске"));
    expect((await app.taskOnDisk("SPA-1")).body).toBe(body);
  });

  it("второй пункт чеклиста, отмеченный до ответа на первый, не теряет первый", async () => {
    const patches = holdFirstPatch();
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    await app.user.click(within(panel).getByRole("checkbox", { name: "первый шаг" }));
    await app.user.click(within(panel).getByRole("checkbox", { name: "второй шаг" }));
    expect(within(panel).getByRole("checkbox", { name: "первый шаг" })).toHaveProperty("checked", true);
    expect(within(panel).getByRole("checkbox", { name: "второй шаг" })).toHaveProperty("checked", false);
    patches.release();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("- [ ] второй шаг"));
    expect((await app.taskOnDisk("SPA-1")).body).toContain("- [x] первый шаг");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });
});

describe("черновик описания при уходе с задачи", () => {
  const LEAVE = "Уйти без сохранения описания?";

  function stubConfirm(answer: boolean) {
    return vi.spyOn(window, "confirm").mockReturnValue(answer);
  }

  async function startDraft(app: RenderedApp) {
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });
    await app.user.click(within(panel).getByRole("button", { name: "Редактировать описание" }));
    await app.user.type(within(panel).getByRole("textbox", { name: "Описание задачи" }), " черновик");
    return panel;
  }

  it("правка агента, пришедшая во время черновика, не затирается молча: сохранение сперва предупреждает", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);
    const agentBody = "Описание\n\nДописано агентом\n";
    await updateTask(app.root, { id: "SPA-1", changes: { body: agentBody }, now: TEST_NOW, via: "cli" });
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Статус" }), "in-progress");
    expect(await within(panel).findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("Задача изменилась на диске"));

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(within(panel).getByRole("alert").textContent).toContain("Описание изменилось на диске"));
    expect((await app.taskOnDisk("SPA-1")).body).toBe(agentBody);

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("черновик"));
  });

  async function holdDraftSave() {
    const patches = holdFirstPatch();
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { beforeRender: patches.beforeRender });
    const panel = await startDraft(app);
    return { patches, app, panel };
  }

  it("своя правка поля во время черновика не выдаётся за конфликт описания", async () => {
    const { patches, app, panel } = await holdDraftSave();

    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");

    const save = within(panel).getByRole("button", { name: "Сохранить" });
    expect(save.getAttribute("aria-busy")).not.toBe("true");
    patches.release();
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));
    await app.user.click(save);

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("черновик"));
    expect((await app.taskOnDisk("SPA-1")).priority).toBe("critical");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("пока описание сохраняется, смена другого поля не открывает повторное «Сохранить»", async () => {
    const { patches, app, panel } = await holdDraftSave();

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");

    expect(within(panel).getByRole("button", { name: "Сохраняем…" }).getAttribute("aria-busy")).toBe("true");
    expect(within(panel).getByRole("button", { name: "Отмена" }).getAttribute("aria-disabled")).toBe("true");
    patches.release();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).priority).toBe("critical"));
    expect((await app.taskOnDisk("SPA-1")).body).toContain("черновик");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("конфликт описания не теряется, если за его сохранением в очереди стоит правка поля", async () => {
    const { patches, app, panel } = await holdDraftSave();

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));
    await updateTask(app.root, { id: "SPA-1", changes: { body: "Описание\n\nДописано агентом\n" }, now: TEST_NOW, via: "cli" });
    await app.user.selectOptions(within(panel).getByRole("combobox", { name: "Приоритет" }), "critical");
    patches.release();

    await waitFor(() => expect(patches.sent).toHaveLength(2));
    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe(""));
    expect(
      within(panel)
        .getAllByRole("alert")
        .map((alert) => alert.textContent)
        .join(),
    ).toContain("Описание изменилось на диске");
  });

  it("задача исчезла с диска во время черновика — карточка остаётся с черновиком и предупреждением", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);

    await rm(join(app.root, "spa/SPA-1.md"));
    await app.emitChange();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Таймауты загрузки" })).toBeNull());

    expect(within(panel).getByRole("alert").textContent).toBe("Задачи SPA-1 больше нет в беклоге: её удалили или перенесли.");
    expect(within(panel).getByRole("textbox", { name: "Описание задачи" })).toHaveProperty("value", expect.stringContaining("черновик"));
  });

  it("«Отмена» после конфликта описания снимает предупреждение: повторять нечего", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);
    await updateTask(app.root, { id: "SPA-1", changes: { body: "Описание\n\nДописано агентом\n" }, now: TEST_NOW, via: "cli" });

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(within(panel).getByRole("alert").textContent).toContain("Описание изменилось на диске"));
    await app.user.click(within(panel).getByRole("button", { name: "Отмена" }));

    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("сохранение описания не забирает фокус из поля, куда человек перешёл, пока оно шло", async () => {
    const { patches, app, panel } = await holdDraftSave();
    const title = within(panel).getByRole("textbox", { name: "Название задачи" });

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));
    await app.user.click(title);
    await app.user.type(title, " и ещё");
    patches.release();

    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body).toContain("черновик"));
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Редактировать описание" })).toBeDefined());
    expect(document.activeElement).toBe(title);
    expect(patches.sent).toHaveLength(1);
  });

  it("дописанное во время сохранения остаётся в редакторе и сохраняется без ложного конфликта", async () => {
    const { patches, app, panel } = await holdDraftSave();
    const description = within(panel).getByRole<HTMLTextAreaElement>("textbox", { name: "Описание задачи" });
    const sentText = description.value;

    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));
    await app.user.type(description, " ещё");

    expect(description.getAttribute("aria-busy")).toBe("true");
    patches.release();
    const save = await within(panel).findByRole("button", { name: "Сохранить" });
    const updatedText = sentText + " ещё";
    expect(description.value).toBe(updatedText);
    expect((await app.taskOnDisk("SPA-1")).body.trimEnd()).toBe(sentText.trimEnd());
    await app.user.click(save);
    await waitFor(async () => expect((await app.taskOnDisk("SPA-1")).body.trimEnd()).toBe(updatedText));
  });

  it("фокус уходит в поле описания и возвращается на «Редактировать описание» после «Отмена» и «Сохранить»", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);
    expect(document.activeElement).toBe(within(panel).getByRole("textbox", { name: "Описание задачи" }));

    await app.user.click(within(panel).getByRole("button", { name: "Отмена" }));
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Редактировать описание" }));

    await app.user.keyboard("{Enter}");
    await app.user.keyboard(" ещё");
    await app.user.click(within(panel).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Редактировать описание" })));
    expect((await app.taskOnDisk("SPA-1")).body).toContain("ещё");
  });

  it("закрытие карточки спрашивает: отказ оставляет черновик, согласие закрывает", async () => {
    const confirm = stubConfirm(false);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);

    await app.user.click(within(panel).getByRole("button", { name: "Закрыть" }));

    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(app.route()).toBe("/p/spa/t/SPA-1");
    expect(within(panel).getByRole<HTMLTextAreaElement>("textbox", { name: "Описание задачи" }).value).toContain("черновик");

    confirm.mockReturnValue(true);
    await app.user.click(within(panel).getByRole("button", { name: "Закрыть" }));

    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Задача SPA-1" })).toBeNull());
    expect(app.route()).toBe("/p/spa");
  });

  it("переход к другой задаче из списка спрашивает, согласие открывает её", async () => {
    const confirm = stubConfirm(false);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    await startDraft(app);
    const otherTask = () => within(screen.getByRole("table")).getByRole("link", { name: "Связана" });

    await app.user.click(otherTask());

    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(app.route()).toBe("/p/spa/t/SPA-1");

    confirm.mockReturnValue(true);
    await app.user.click(otherTask());

    expect(await screen.findByRole("complementary", { name: "Задача SPA-4" })).toBeDefined();
  });

  it("ссылка на связанную задачу в карточке и проект в боковой панели спрашивают", async () => {
    const confirm = stubConfirm(false);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);

    await app.user.click(within(panel).getByRole("link", { name: "Блокер" }));
    await app.user.click(screen.getByRole("link", { name: "Проекты" }));

    expect(confirm).toHaveBeenCalledTimes(2);
    expect(app.route()).toBe("/p/spa/t/SPA-1");
  });

  it("«назад» в браузере спрашивает", async () => {
    const confirm = stubConfirm(false);
    const app = await renderApp(FILES, "/p/spa");
    await app.user.click(await screen.findByRole("link", { name: "Таймауты загрузки" }));
    await startDraft(app);

    await act(async () => {
      await app.router.navigate(-1);
    });

    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(app.route()).toBe("/p/spa/t/SPA-1");
  });

  it("согласие на «назад» уходит со страницы задачи", async () => {
    const confirm = stubConfirm(true);
    const app = await renderApp(FILES, "/p/spa");
    await app.user.click(await screen.findByRole("link", { name: "Таймауты загрузки" }));
    await startDraft(app);

    await act(async () => {
      await app.router.navigate(-1);
    });

    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(app.route()).toBe("/p/spa");
    expect(screen.queryByRole("complementary", { name: "Задача SPA-1" })).toBeNull();
  });

  it("перезагрузка с черновиком получает предупреждение браузера", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);

    const beforeCancel = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeCancel);
    expect(beforeCancel.defaultPrevented).toBe(true);

    await app.user.click(within(panel).getByRole("button", { name: "Отмена" }));

    const afterCancel = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(afterCancel);
    expect(afterCancel.defaultPrevented).toBe(false);
  });

  it("смена фильтра и переходы без черновика ничего не спрашивают", async () => {
    const confirm = stubConfirm(false);
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await startDraft(app);

    await openListFilters(app.user);
    await app.user.click(within(screen.getByRole("group", { name: "Статус" })).getByRole("button", { name: "сделана" }));

    expect(app.route()).toContain("status=");
    expect(within(panel).getByRole("textbox", { name: "Описание задачи" })).toBeDefined();

    await app.user.click(within(panel).getByRole("button", { name: "Отмена" }));
    await app.user.click(within(screen.getByRole("table")).getByRole("link", { name: "Связана" }));

    expect(await screen.findByRole("complementary", { name: "Задача SPA-4" })).toBeDefined();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("отклик на сохранение", () => {
  it("после сохранения карточка говорит «Сохранено»", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1");
    const panel = await screen.findByRole("complementary", { name: "Задача SPA-1" });

    const priority = within(panel).getByRole("combobox", { name: "Приоритет" });
    await app.user.selectOptions(priority, "critical");

    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Сохранено"));
  });
});

describe("английский язык", () => {
  it("поля и отклик на сохранение карточки переведены", async () => {
    const app = await renderApp(FILES, "/p/spa/t/SPA-1", undefined, { language: "en" });
    const panel = await screen.findByRole("complementary", { name: "Task SPA-1" });

    expect(within(panel).getByRole("combobox", { name: "Status" })).toBeDefined();

    const priority = within(panel).getByRole("combobox", { name: "Priority" });
    await app.user.selectOptions(priority, "critical");

    await waitFor(() => expect(within(panel).getByRole("status").textContent).toBe("Saved"));
  });
});
