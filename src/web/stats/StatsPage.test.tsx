import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RouteObject } from "react-router";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { gitCommitAll, gitShortHead, makeGitRepo, makeTempDir, projectFile, taskFile, writeFiles } from "../../core/store/testing/temp-dirs";
import { routes } from "../app/App";
import { freezeDate } from "../testing/freeze-date";
import { interceptApi, renderApp, type RenderedApp } from "../testing/render-app";
import { StatsPage } from "./StatsPage";
import { NBSP } from "../../core/i18n/plural";
import type { Language } from "../../core/i18n/language";
import type { StatsReport } from "../../core/api/contract";
import { MEMORY_SAMPLE_INTERVAL_MS } from "../../core/api/memory";

const MINUS = "\u2212";
const spacedAs = (text: string) => (name: string) => name.replace(/\s+/g, " ") === text;

const ROLLING_WEEK_NAME = spacedAs("За 7 дней · 11–18 сент.");

const FILES = {
  "spa/project.md": projectFile("SPA"),
  "spa/SPA-1.md": taskFile("SPA-1", { title: "Таймауты", priority: "high", tags: "[upload]", source: "src/upload/client.ts:88", created: "2026-09-10T10:00:00+03:00" }),
  "spa/SPA-2.md": taskFile("SPA-2", { title: "Логин", created: "2026-09-16T10:00:00+03:00" }),
  "spa/SPA-3.md": taskFile("SPA-3", { title: "Починили", status: "done", closed: "2026-09-17T10:00:00+03:00", created: "2026-09-15T10:00:00+03:00" }),
  "torg-io/project.md": projectFile("TI"),
  "torg-io/TI-1.md": taskFile("TI-1", { title: "Каталог", created: "2026-09-17T10:00:00+03:00" }),
};

type StatsAnswer = (real: () => Promise<Response>) => Promise<Response>;

const passThrough: StatsAnswer = (real) => real();

const failStats: StatsAnswer = () => Promise.resolve(new Response(JSON.stringify({ errors: ["сбой"] }), { status: 500 }));

async function renderStatsWith(firstAnswer: StatsAnswer) {
  let answer = firstAnswer;
  const app = await renderApp(FILES, "/stats", routes, {
    beforeRender: interceptApi((path, _init, passOn) => (path === "/api/stats" ? answer(passOn) : passOn())),
  });
  return { app, answerStatsWith: (next: StatsAnswer) => (answer = next) };
}

function holdFailure() {
  let release = () => {};
  let started = false;
  const answer: StatsAnswer = (real) => {
    started = true;
    return new Promise<void>((resolve) => (release = resolve)).then(() => failStats(real));
  };
  return { answer, release: () => release(), started: () => started };
}

function refetchStats() {
  freezeDate(new Date(Date.now() + 120_000).toISOString());
  focusManager.setFocused(false);
  focusManager.setFocused(undefined);
}

describe("страница статистики", () => {
  it("показывает заголовок, четыре числа, недели и подпись о журнале", async () => {
    await renderApp(FILES, "/stats");

    expect(await screen.findByRole("heading", { level: 1, name: "Статистика · Проекты" })).toBeDefined();
    await waitFor(() => expect(document.title).toBe("Статистика · Проекты — Беклог"));
    const week = await screen.findByRole("group", { name: ROLLING_WEEK_NAME });
    expect(within(week).getByText("+2")).toBeDefined();
    expect(within(week).getByText("создано 3, закрыто 1")).toBeDefined();
    expect(screen.getByRole("figure", { name: new RegExp(`12${NBSP}недель: создано 4, закрыто 1, открыто сейчас 3`) })).toBeDefined();
    expect(screen.getByText(/Журнал ещё пуст/)).toBeDefined();
  });

  it("статистика проекта с id «all» не выдаётся за статистику всех проектов", async () => {
    const app = await renderApp({ ...FILES, "all/project.md": projectFile("ALL"), "all/ALL-1.md": taskFile("ALL-1", { title: "Своя", created: "2026-09-17T10:00:00+03:00" }) }, "/p/all/stats");
    expect(within(await screen.findByRole("group", { name: ROLLING_WEEK_NAME })).getByText(/^создано 1,/)).toBeDefined();

    await act(() => app.router.navigate("/stats"));

    await waitFor(() => expect(within(screen.getByRole("group", { name: ROLLING_WEEK_NAME })).getByText("создано 4, закрыто 1")).toBeDefined());
  });

  it("«Задачи сегодня» считает заведённые и закрытые за день в выбранной области", async () => {
    const today = {
      ...FILES,
      "spa/SPA-4.md": taskFile("SPA-4", { title: "Сегодняшняя", created: "2026-09-18T10:00:00+03:00" }),
      "spa/SPA-5.md": taskFile("SPA-5", { title: "Закрыли сегодня", status: "done", closed: "2026-09-18T11:00:00+03:00", created: "2026-09-12T10:00:00+03:00" }),
      "torg-io/TI-2.md": taskFile("TI-2", { title: "Чужая сегодняшняя", created: "2026-09-18T10:00:00+03:00" }),
    };

    await renderApp(today, "/p/spa/stats");
    const own = await screen.findByRole("group", { name: "Задачи сегодня" });

    expect(own.textContent).toContain("+1");
    expect(own.textContent).toContain(`${MINUS}1`);
  });

  it("«Задачи сегодня» в области «Проекты» считает все активные проекты", async () => {
    const today = {
      ...FILES,
      "spa/SPA-4.md": taskFile("SPA-4", { title: "Сегодняшняя", created: "2026-09-18T10:00:00+03:00" }),
      "torg-io/TI-2.md": taskFile("TI-2", { title: "Чужая сегодняшняя", created: "2026-09-18T10:00:00+03:00" }),
    };

    await renderApp(today, "/stats");
    const all = await screen.findByRole("group", { name: "Задачи сегодня" });

    expect(all.textContent).toContain("+2");
    expect(all.textContent).toContain(`${MINUS}0`);
  });

  it("сравнение с прошлой неделей: стрелка, величина и пояснение для экранного диктора", async () => {
    const created = (at: string, task: string) => JSON.stringify({ at, task, via: "cli", kind: "created", type: "task", priority: "medium", tags: [] });
    await renderApp(
      {
        ...FILES,
        "spa/SPA-6.md": taskFile("SPA-6", { title: "Прошлая неделя", created: "2026-09-08T10:00:00+03:00" }),
        "spa/journal.jsonl": [
          created("2026-09-05T10:00:00+03:00", "SPA-1"),
          created("2026-09-08T10:00:00+03:00", "SPA-6"),
          created("2026-09-16T10:00:00+03:00", "SPA-2"),
          created("2026-09-15T10:00:00+03:00", "SPA-3"),
        ].join("\n"),
      },
      "/p/spa/stats",
    );

    const week = await screen.findByRole("group", { name: ROLLING_WEEK_NAME });
    expect(week.textContent).toContain(`↓${NBSP}1 к прошлой неделе`);
    expect(within(week).getByText("на 1 меньше, чем неделю назад — лучше")).toBeDefined();
  });

  it("ссылка «Статистика» в боковой панели сохраняет проект, переключение проекта остаётся на статистике", async () => {
    const app = await renderApp(FILES, "/p/spa");
    await screen.findAllByRole("row");

    await app.user.click(screen.getByRole("link", { name: /^Статистика/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Статистика · spa" })).toBeDefined();
    expect(app.route()).toBe("/p/spa/stats");

    await app.user.click(screen.getByRole("link", { name: /^ti/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Статистика · ti" })).toBeDefined();
    expect(app.route()).toBe("/p/torg-io/stats");

    await app.user.click(screen.getByRole("link", { name: "Задачи" }));
    expect(await screen.findByRole("heading", { level: 1, name: "ti" })).toBeDefined();
    expect(app.route()).toBe("/p/torg-io");
  });

  it("битые строки журнала — предупреждение", async () => {
    await renderApp({ ...FILES, "spa/journal.jsonl": "сломано\n" }, "/stats");

    expect(await screen.findByText("Не удалось разобрать строк журнала: 1. Они не входят в статистику — проверьте формат строк в journal.jsonl проекта.")).toBeDefined();
  });

  it("строка журнала с неизвестным значением — предупреждение, значение не теряется", async () => {
    const line = JSON.stringify({ at: "2026-09-18T10:00:00+03:00", task: "SPA-1", via: "cli", kind: "category", from: "bug", to: "old-name" });
    await renderApp({ ...FILES, "spa/journal.jsonl": `${line}\n` }, "/stats");

    expect(await screen.findByText(/Строк журнала с неизвестным значением: 1\./)).toBeDefined();
  });

  async function renderEffectWithDelayedSettings(projectId: string, language: Language) {
    const settings: PromiseWithResolvers<void> = Promise.withResolvers();
    const reports: string[] = [];
    await renderApp(FILES, `/p/${projectId}/stats/effect`, routes, {
      language,
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/settings") await settings.promise;
        if (path.startsWith("/api/stats") && !path.startsWith("/api/stats/signals")) reports.push(path);
        return passOn();
      }),
    });
    try {
      await waitFor(() => expect(reports).toEqual([`/api/stats/effect?project=${projectId}`]));
    } finally {
      settings.resolve();
    }
    return reports;
  }

  it("до ответа настроек загружает только выбранный отчёт проекта и показывает его на выбранном языке без повторного запроса", async () => {
    const reports = await renderEffectWithDelayedSettings("spa", "en");
    await screen.findByRole("region", { name: "Effectiveness" });
    expect(reports).toHaveLength(1);
  });

  it("недоступный проект не запрашивается повторно при показе ошибки ранней загрузки", async () => {
    const reports = await renderEffectWithDelayedSettings("missing", "ru");
    await screen.findByText("Проект не найден.");
    expect(reports).toHaveLength(1);
  });

  it("если проект создали после раннего 404, при загрузке настроек появляется его отчёт", async () => {
    const settings: PromiseWithResolvers<void> = Promise.withResolvers();
    const missing: PromiseWithResolvers<void> = Promise.withResolvers();
    const app = await renderApp(FILES, "/p/new/stats/effect", routes, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/settings") await settings.promise;
        const response = await passOn();
        if (path === "/api/stats/effect?project=new" && response.status === 404) missing.resolve();
        return response;
      }),
    });
    try {
      await missing.promise;
      await writeFiles(app.root, { "new/project.md": projectFile("NEW"), "new/NEW-1.md": taskFile("NEW-1") });
      await app.emitChange([join(app.root, "new", "project.md")]);
    } finally {
      settings.resolve();
    }
    await screen.findByRole("region", { name: "Эффективность" });
  });

  it.each([
    { age: 0, expected: 1 },
    { age: 120_000, expected: 2 },
  ])("при подключении ленты обновляет только устаревший отчёт проекта (возраст $age мс)", async ({ age, expected }) => {
    const connect: PromiseWithResolvers<void> = Promise.withResolvers();
    let reports = 0;
    let projects = 0;
    const app = await renderApp(FILES, "/p/spa/stats/code", routes, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/events") await connect.promise;
        if (path === "/api/stats/code?project=spa") reports++;
        if (path === "/api/projects") projects++;
        return passOn();
      }),
    });
    await screen.findByText("Долг не лежит в коде, который меняли за 90 дней");
    freezeDate(new Date(Date.now() + age).toISOString());
    connect.resolve();
    await act(() => app.eventsReady);
    expect(projects).toBe(1);
    expect(reports).toBe(expected);
  });

  it("при подключении во время загрузки отчёта догоняет пропущенную правку", async () => {
    const connect: PromiseWithResolvers<void> = Promise.withResolvers();
    const subscribed: PromiseWithResolvers<void> = Promise.withResolvers();
    const firstReport: PromiseWithResolvers<void> = Promise.withResolvers();
    const app = await renderApp(FILES, "/stats", routes, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/events") await connect.promise;
        const response = await passOn();
        if (path === "/api/events") subscribed.resolve();
        if (path === "/api/stats") {
          firstReport.resolve();
          await subscribed.promise;
        }
        return response;
      }),
    });
    await firstReport.promise;
    await writeFiles(app.root, { "spa/SPA-4.md": taskFile("SPA-4", { created: "2026-09-18T10:00:00+03:00" }) });
    await app.emitChange();
    connect.resolve();
    await screen.findByText("создано 4, закрыто 1");
  });

  it("завершает первую загрузку отчёта и показывает изменения, пришедшие во время неё", async () => {
    const firstReportReady: PromiseWithResolvers<void> = Promise.withResolvers();
    const releaseFirstReport: PromiseWithResolvers<void> = Promise.withResolvers();
    const { app, answerStatsWith } = await renderStatsWith(async (real) => {
      const response = await real();
      firstReportReady.resolve();
      await releaseFirstReport.promise;
      return response;
    });
    await firstReportReady.promise;
    const releaseRefresh: PromiseWithResolvers<void> = Promise.withResolvers();
    answerStatsWith(async (real) => {
      await releaseRefresh.promise;
      return real();
    });

    const taskPath = "spa/SPA-4.md";
    await writeFiles(app.root, { [taskPath]: taskFile("SPA-4", { title: "Новая", created: "2026-09-18T10:00:00+03:00" }) });
    await app.emitChange([join(app.root, taskPath)]);
    releaseFirstReport.resolve();

    await screen.findByText("создано 3, закрыто 1");
    releaseRefresh.resolve();
    expect(await screen.findByText("создано 4, закрыто 1")).toBeDefined();
  });

  it("битые строки журнала, появившиеся после загрузки, объявляются через область статуса, существовавшую до них", async () => {
    const app = await renderApp(FILES, "/stats");
    await screen.findByRole("group", { name: ROLLING_WEEK_NAME });
    const statusesBefore = screen.getAllByRole("status");

    await writeFiles(app.root, { "spa/journal.jsonl": "сломано\n" });
    await app.emitChange();
    refetchStats();

    const announced = (await screen.findByText(/Не удалось разобрать строк журнала: 1/)).closest("[role=status]");
    expect(statusesBefore).toContain(announced);
  });

  it("в области «Проекты» под заголовком видно, сколько проектов учтено", async () => {
    await renderApp({ ...FILES, "torg-io/project.md": projectFile("TI", [], { active: false }) }, "/stats");

    expect(await within(await screen.findByRole("main")).findByText("учтено 1 из 2 проектов")).toBeDefined();
  });

  it("ошибка первой загрузки: «Повторить» передаёт фокус области состояния, после загрузки — заголовку страницы", async () => {
    const { app, answerStatsWith } = await renderStatsWith(failStats);
    expect(await screen.findByText("Сервер вернул ошибку: сбой. Повторите; если не проходит — перезапустите сервер беклога.")).toBeDefined();

    const held = holdFailure();
    answerStatsWith(held.answer);
    await app.user.click(screen.getByRole("button", { name: "Повторить" }));

    await waitFor(() => expect(document.activeElement?.textContent).toBe("Считаем статистику…"));
    expect(document.activeElement?.getAttribute("role")).toBe("status");

    held.release();
    expect(await screen.findByRole("button", { name: "Повторить" })).toBeDefined();

    answerStatsWith(passThrough);
    await app.user.click(screen.getByRole("button", { name: "Повторить" }));

    await screen.findByRole("group", { name: ROLLING_WEEK_NAME });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })));
  });

  it("ошибка обновления: «Повторить» держит фокус и подпись «Повторяем…», пока идёт повтор", async () => {
    const { app, answerStatsWith } = await renderStatsWith(passThrough);
    await screen.findByRole("group", { name: ROLLING_WEEK_NAME });

    answerStatsWith(failStats);
    refetchStats();
    const retry = await screen.findByRole("button", { name: "Повторить" });

    const held = holdFailure();
    answerStatsWith(held.answer);
    await app.user.click(retry);

    const busy = await screen.findByRole("button", { name: "Повторяем…" });
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(busy);

    held.release();
    expect(await screen.findByRole("button", { name: "Повторить" })).toBe(document.activeElement);
  });

  it("фоновый перезапрос упавшего отчёта не переключает «Повторить» в «Повторяем…» — кнопка нажимается", async () => {
    const { answerStatsWith } = await renderStatsWith(passThrough);
    await screen.findByRole("group", { name: ROLLING_WEEK_NAME });
    answerStatsWith(failStats);
    refetchStats();
    await screen.findByRole("button", { name: "Повторить" });

    const held = holdFailure();
    answerStatsWith(held.answer);
    refetchStats();
    await waitFor(() => expect(held.started()).toBe(true));

    expect(screen.getByRole("button", { name: "Повторить" }).getAttribute("aria-disabled")).toBeNull();
    held.release();
  });

  it("ошибка обновления не прячет уже загруженные цифры: над ними ошибка и «Повторить»", async () => {
    const { answerStatsWith } = await renderStatsWith(passThrough);
    await screen.findByRole("group", { name: ROLLING_WEEK_NAME });

    answerStatsWith(failStats);
    refetchStats();

    const retry = await screen.findByRole("button", { name: "Повторить" });
    const week = screen.getByRole("group", { name: ROLLING_WEEK_NAME });
    expect(within(week).getByText("+2")).toBeDefined();
    expect(screen.getByText("Сервер вернул ошибку: сбой. Повторите; если не проходит — перезапустите сервер беклога.")).toBeDefined();
    expect(retry.compareDocumentPosition(week) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("без задач — «Задач пока нет»", async () => {
    await renderApp({ "spa/project.md": projectFile("SPA") }, "/stats");

    expect(await screen.findByText("Задач пока нет.")).toBeDefined();
  });

  it("неизвестный проект — «Проект не найден» без кнопки «Повторить»", async () => {
    await renderApp(FILES, "/p/nope/stats");

    expect(await screen.findByText("Проект не найден.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("где болит: папки из source и теги — ссылки на отфильтрованный список", async () => {
    await renderApp(FILES, "/p/spa/stats");
    const panel = await screen.findByRole("region", { name: "Где болит" });

    expect(within(panel).getByText("src/upload")).toBeDefined();
    expect(
      within(panel)
        .getByRole("link", { name: /#upload/ })
        .getAttribute("href"),
    ).toBe("/p/spa?tag=upload");
  });

  it("возраст открытых: корзины и критичные с высокими старше недели", async () => {
    await renderApp(FILES, "/p/spa/stats");
    const panel = await screen.findByRole("region", { name: "Возраст открытых" });

    expect(within(panel).getByText("Критичные и высокие от 7 дней: 1")).toBeDefined();
    expect(within(panel).getByRole("img", { name: spacedAs("до 7 дней: 1 (средних 1); 7–30 дней: 1 (высоких 1); 30–90 дней: 0; от 90 дней: 0") })).toBeDefined();
  });

  it("без закрытий сохраняет данные о созданных задачах и объясняет отсутствие причин", async () => {
    await renderApp(FILES, "/p/torg-io/stats");
    const panel = within(await screen.findByRole("region", { name: "Как закрываются" }));

    expect(panel.getByText("За этот период задач не закрывали.")).toBeDefined();
    expect(panel.queryByRole("img")).toBeNull();
    expect(panel.getByText("Без source среди созданных").closest("li")?.textContent).toContain("100%");
  });

  it("как закрываются: причины, шум и возвраты", async () => {
    await renderApp(FILES, "/p/spa/stats");
    const panel = await screen.findByRole("region", { name: "Как закрываются" });

    expect(within(panel).getByText("сделано")).toBeDefined();
    expect(within(panel).getByText("сделано").closest("li")?.textContent).toBe("сделано1");
    expect(within(panel).getByText("Дубли среди закрытых").closest("li")?.textContent).toBe("Дубли среди закрытых0%");
    expect(within(panel).getByText("Возвраты").closest("li")?.textContent).toBe("Возвраты0");
  });
});

describe("вкладки статистики", () => {
  it("«Обзор» активен по умолчанию, «Качество» меняет адрес и заголовок вкладки", async () => {
    const app = await renderApp(FILES, "/stats");
    const tabs = await screen.findByRole("navigation", { name: "Разделы статистики" });
    expect(within(tabs).getByRole("link", { name: "Обзор" }).getAttribute("aria-current")).toBe("page");

    await app.user.click(within(tabs).getByRole("link", { name: "Качество" }));

    await waitFor(() => expect(app.route()).toBe("/stats/quality"));
    await waitFor(() => expect(document.title).toBe("Качество · Статистика · Проекты — Беклог"));
    expect(within(tabs).getByRole("link", { name: "Качество" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("link", { name: "Поток" })).toBeNull();
  });

  it("пока грузится код вкладки, страница помечена занятой", async () => {
    let release = () => {};
    const chunk = new Promise<void>((resolve) => (release = resolve));
    const slowTabRoutes: RouteObject[] = [
      {
        path: "stats",
        Component: StatsPage,
        children: [
          { index: true, element: <p>обзор</p> },
          { path: "code", lazy: async () => chunk.then(() => ({ element: <p>код</p> })) },
        ],
      },
    ];
    const app = await renderApp(FILES, "/stats", slowTabRoutes);
    await screen.findByText("обзор");

    await app.user.click(screen.getByRole("link", { name: "Код" }));

    expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("true");
    release();
    expect(await screen.findByText("код")).toBeDefined();
    expect(screen.getByRole("main").getAttribute("aria-busy")).toBeNull();
  });

  it("старый адрес «Потока» открывает «Обзор»", async () => {
    await renderApp(FILES, "/stats/flow");

    expect(await screen.findByRole("group", { name: ROLLING_WEEK_NAME })).toBeDefined();
    expect(document.title).toBe("Статистика · Проекты — Беклог");
  });
});

describe("вкладка «Код»", () => {
  it("меняется × долг, плотность, кто исправил и недоступный репозиторий", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/upload/client.ts": "a\nb\n" });
    gitCommitAll(repo, "fix: upload\n\nCo-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>", "2026-09-12T10:00:00+03:00");
    const sha = gitShortHead(repo);
    const app = await renderApp(
      {
        ...FILES,
        "spa/project.md": projectFile("SPA", [repo, "/nope/repo"]),
        "spa/SPA-4.md": taskFile("SPA-4", {
          title: "Починили загрузку",
          status: "done",
          resolution: "fixed",
          reason: `"Исправлено в ${sha}"`,
          created: "2026-09-11T10:00:00+03:00",
          closed: "2026-09-13T10:00:00+03:00",
        }),
      },
      "/p/spa/stats",
    );

    await app.user.click(await screen.findByRole("link", { name: "Код" }));

    const churnPanel = await screen.findByRole("region", { name: "Долг в часто меняемом коде" });
    expect(app.route()).toBe("/p/spa/stats/code");
    await waitFor(() => expect(document.title).toBe("Код · Статистика · spa — Беклог"));
    expect(within(churnPanel).getByText("src/upload")).toBeDefined();
    expect(within(churnPanel).getByText("1 коммит")).toBeDefined();
    expect(within(churnPanel).getByText("1 задача, вес 4")).toBeDefined();
    const densityPanel = screen.getByRole("region", { name: "Плотность долга" });
    expect(within(densityPanel).getByText("1000 на 1000 строк")).toBeDefined();
    expect(screen.getByText("Нет доступа к репозиторию: /nope/repo. Проверьте путь в repos файла project.md и что это git-репозиторий.")).toBeDefined();
  });

  it("без репозиториев и исправлений — пустые состояния", async () => {
    await renderApp(FILES, "/stats/code");

    expect(await screen.findByText("Долг не лежит в коде, который меняли за 90 дней")).toBeDefined();
    expect(screen.getByText("Нет данных о коде: у проектов нет доступных репозиториев")).toBeDefined();
  });
});

describe("вкладка «Качество»", () => {
  const cells = (row: HTMLElement) =>
    [within(row).getByRole("rowheader"), ...within(row).getAllByRole("cell")].map((cell) => {
      const content = cell.cloneNode(true) as HTMLElement;
      content.querySelectorAll('[aria-hidden="true"]').forEach((label) => label.remove());
      return content.textContent;
    });

  it("точность, категории и происхождение", async () => {
    const event = (fields: Record<string, unknown>) => JSON.stringify({ via: "check", ...fields });
    const app = await renderApp(
      {
        ...FILES,
        "spa/journal.jsonl": `${[
          event({ at: "2026-09-16T10:00:00+03:00", task: "SPA-1", kind: "candidate", evidence: "source-changed", mode: "changed" }),
          event({ at: "2026-09-17T10:00:00+03:00", task: "SPA-1", kind: "verified", via: "cli" }),
        ].join("\n")}\n`,
      },
      "/stats",
    );

    await app.user.click(await screen.findByRole("link", { name: "Качество" }));

    const accuracyPanel = await screen.findByRole("region", { name: "Точность по типам кандидатов" });
    await waitFor(() => expect(app.route()).toBe("/stats/quality"));
    await waitFor(() => expect(document.title).toBe("Качество · Статистика · Проекты — Беклог"));
    expect(cells(within(accuracyPanel).getByRole("row", { name: /код изменился/ }))).toEqual(["код изменился", "1", "0", "1", "0", "0%"]);
    expect(cells(within(accuracyPanel).getByRole("row", { name: /до записи способа/ }))).toEqual(["└ из них до записи способа", "1", "0", "1", "0", "0%"]);
    expect(screen.queryByRole("heading", { name: "Точность по моделям" })).toBeNull();
    const categoriesPanel = screen.getByRole("region", { name: "Категории" });
    expect(cells(within(categoriesPanel).getByRole("row", { name: /не указана/ }))).toEqual(["не указана", "3", "8", "4", "1"]);
    const originPanel = screen.getByRole("region", { name: "Происхождение" });
    expect(cells(within(originPanel).getByRole("row", { name: /не записано/ }))).toEqual(["не записано", "4", "3", "0"]);
    expect(within(originPanel).getByText("Ветки появятся у задач, заведённых через backlog new в репозитории")).toBeDefined();
  });

  it("точность по моделям сохраняет кандидатов без модели в общем итоге", async () => {
    const candidate = (task: string, model?: string) => JSON.stringify({ at: "2026-09-16T10:00:00+03:00", task, via: "check", kind: "candidate", evidence: "source-changed", mode: "changed", model });
    await renderApp(
      {
        ...FILES,
        "spa/journal.jsonl": [
          candidate("SPA-1", "gpt-5"),
          candidate("SPA-2"),
          candidate("SPA-3", "gpt-5"),
          JSON.stringify({ at: "2026-09-17T10:00:00+03:00", task: "SPA-1", via: "cli", kind: "verified" }),
        ].join("\n"),
        "torg-io/journal.jsonl": candidate("TI-1", "claude-opus-4-6"),
      },
      "/stats/quality",
    );

    const accuracy = await screen.findByRole("region", { name: "Точность по типам кандидатов" });
    const models = screen.getByRole("region", { name: "Точность по моделям" });
    expect(cells(within(models).getByRole("row", { name: /gpt-5/ }))).toEqual(["gpt-5", "2", "1", "1", "0", "50%"]);
    expect(cells(within(models).getByRole("row", { name: /claude-opus-4-6/ }))).toEqual(["claude-opus-4-6", "1", "0", "0", "1", "—"]);
    expect(within(models).getAllByRole("rowheader")).toHaveLength(2);
    expect(cells(within(accuracy).getByRole("row", { name: /Всего/ }))).toEqual(["Всего", "4", "1", "1", "2", "50%"]);
  });

  it("категория, которой нет в списке, — строка «неизвестна»", async () => {
    const created = JSON.stringify({ at: "2026-09-16T10:00:00+03:00", task: "SPA-9", via: "cli", kind: "created", type: "task", priority: "medium", tags: [], category: "old-name" });
    await renderApp({ ...FILES, "spa/journal.jsonl": `${created}\n` }, "/stats/quality");

    const categoriesPanel = await screen.findByRole("region", { name: "Категории" });

    expect(within(categoriesPanel).getByRole("rowheader", { name: "неизвестна" })).toBeDefined();
  });

  it("без кандидатов — пустое состояние точности", async () => {
    await renderApp(FILES, "/stats/quality");

    expect(await screen.findByText("Проверка ещё не находила кандидатов")).toBeDefined();
  });
});

describe("вкладка «Эффект»", () => {
  it("без вынесенных агентом задач — пояснение вместо нулевой доли шума", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "init", "2026-09-12T10:00:00+03:00");
    await renderApp({ ...FILES, "spa/project.md": projectFile("SPA", [repo]) }, "/p/spa/stats/effect");

    const noise = await screen.findByRole("group", { name: "Шум без беклога" });
    expect(within(noise).getByText("—")).toBeDefined();
    expect(screen.getByText(/^Задач, вынесенных агентом попутно, пока нет/)).toBeDefined();
    expect(within(screen.getByRole("group", { name: "Строк в пулреквестах" })).getByText("2")).toBeDefined();
    const explainer = screen.getByRole("region", { name: "Как считается выигрыш" });
    expect(within(explainer).getByText("Сейчас: вынесенных задач пока нет — считать не из чего")).toBeDefined();
  });

  it("числа, график и таблица; без 5 исправлений — оценки нет", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    await writeFiles(repo, { "src/a.ts": "a\nb\n" });
    gitCommitAll(repo, "init", "2026-09-12T10:00:00+03:00");
    const createdByAgent = (task: string, at: string) => JSON.stringify({ at, task, via: "cli", kind: "created", type: "task", priority: "medium", tags: [], found: "incidental" });
    const journal = [createdByAgent("SPA-1", "2026-09-10T10:00:00+03:00"), createdByAgent("SPA-2", "2026-09-16T10:00:00+03:00")].join("\n");
    const app = await renderApp({ ...FILES, "spa/project.md": projectFile("SPA", [repo]), "spa/journal.jsonl": `${journal}\n` }, "/p/spa/stats");

    await app.user.click(await screen.findByRole("link", { name: "Эффект" }));

    const kept = await screen.findByRole("group", { name: "Посторонних правок вынесено" });
    expect(app.route()).toBe("/p/spa/stats/effect");
    await waitFor(() => expect(document.title).toBe("Эффект · Статистика · spa — Беклог"));
    expect(within(kept).getByText("0 строк")).toBeDefined();
    expect(within(kept).getByText("исправлено 0; оценка ожидающих появится после 5 исправлений · код 0, тесты 0")).toBeDefined();
    expect(within(screen.getByRole("group", { name: "Строк в пулреквестах" })).getByText("2")).toBeDefined();
    expect(screen.getByRole("figure", { name: new RegExp(`^За 12${NBSP}недель \\(с внедрения, если оно позже\\): в пулреквестах 2`) })).toBeDefined();
    const effectFigures = screen.getByRole("group", { name: spacedAs("за 12 недель (с внедрения, если оно позже) · 29 июн. – 18 сент.") });
    expect(within(effectFigures).getByRole("group", { name: "Посторонних правок вынесено" })).toBeDefined();
    expect(screen.queryByText("с внедрения беклога")).toBeNull();
    expect(within(screen.getByRole("region", { name: "По проектам" })).getByText("за 12 недель (с внедрения, если оно позже) · 29 июн. – 18 сент.")).toBeDefined();

    const grain = screen.getByRole("group", { name: "Масштаб графика «Эффективность»" });
    expect(within(grain).getByRole("button", { name: "неделя" }).getAttribute("aria-pressed")).toBe("true");

    await app.user.click(within(grain).getByRole("button", { name: "день" }));

    expect(within(grain).getByRole("button", { name: "день" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(grain).getByRole("button", { name: "неделя" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("figure", { name: new RegExp(`^За 30${NBSP}дней: по теме пулреквестов 2${NBSP}строки, вынесено 0${NBSP}строк$`) })).toBeDefined();

    const explainer = screen.getByRole("region", { name: "Как считается выигрыш" });
    expect(within(explainer).getByText("Сейчас: 0 задач — 0 строк")).toBeDefined();
    expect(within(explainer).getByText(/^Сейчас: \d+ задач[аи]?, оценка появится после 5 исправлений$/)).toBeDefined();
    expect(within(explainer).getByText("Сейчас: код 0, тесты 0")).toBeDefined();
  });
});

describe("вкладка «Стоимость»", () => {
  it("заголовок, число вызовов CLI, цена без известных цен моделей, таблица «Команды» и сводка памяти сервера", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const transcriptsDir = await makeTempDir();
    const at = "2026-09-18T09:00:00.000Z";
    await writeFiles(transcriptsDir, {
      "proj1/session.jsonl":
        [
          { type: "user", isMeta: true, timestamp: at, cwd: repo, message: { content: "Stop hook feedback:\nБеклог spa: тест" } },
          {
            type: "assistant",
            timestamp: at,
            cwd: repo,
            message: { model: "model-without-price", usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n") + "\n",
    });
    const runs =
      [
        { at: "2026-09-18T09:30:00+03:00", command: "hook stop", cwd: repo, ms: 120, rssMb: 90, exitCode: 0 },
        { at: "2026-09-18T09:31:00+03:00", command: "list", cwd: repo, ms: 40, rssMb: 80, exitCode: 0 },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n";

    const app = await renderApp({ "spa/project.md": projectFile("SPA", [repo]), ".runs.jsonl": runs }, "/p/spa/stats", routes, {
      transcriptsDir,
      beforeRender: (backlog) => backlog.memory.sample(),
    });

    await app.user.click(await screen.findByRole("link", { name: "Стоимость" }));

    await waitFor(() => expect(app.route()).toBe("/p/spa/stats/cost"));
    await waitFor(() => expect(document.title).toBe("Стоимость · Статистика · spa — Беклог"));

    const cliCalls = await screen.findByRole("group", { name: "Вызовов CLI" });
    expect(within(cliCalls).getByText("1")).toBeDefined();

    const apiPrice = screen.getByRole("group", { name: "По ценам API" });
    expect(within(apiPrice).getByText("—")).toBeDefined();
    expect(within(apiPrice).queryByText("без моделей с неизвестной ценой")).toBeNull();
    expect(screen.getByRole("figure", { name: new RegExp(`^За 30${NBSP}дней: из-за хука .*, по ценам API —; запусков хука 1, других команд 1$`) })).toBeDefined();

    const commands = screen.getByRole("region", { name: "Команды" });
    expect(within(commands).getByRole("row", { name: /list/ })).toBeDefined();

    expect(await screen.findByRole("figure", { name: new RegExp(`Сейчас \\S+${NBSP}МиБ, максимум за 1${NBSP}час \\S+${NBSP}МиБ`) })).toBeDefined();
    expect(screen.getByText("Данные о расходе есть с 18 сент.")).toBeDefined();
  });

  it("подключение и правки задач не перезапрашивают историю памяти того же процесса", async () => {
    const connect: PromiseWithResolvers<void> = Promise.withResolvers();
    let requests = 0;
    const app = await renderApp(FILES, "/stats/cost", routes, {
      beforeRender: interceptApi(async (path, _init, passOn) => {
        if (path === "/api/events") await connect.promise;
        if (path === "/api/stats/memory") requests++;
        return passOn();
      }),
    });
    await screen.findByRole("region", { name: "Память сервера" });
    connect.resolve();
    await act(() => app.eventsReady);
    await act(() => app.emitChange());
    expect(requests).toBe(1);
  });

  it("сбой запроса памяти виден в панели, «Повторить» загружает график", async () => {
    let failMemory = true;
    const app = await renderApp({ "spa/project.md": projectFile("SPA") }, "/stats/cost", routes, {
      transcriptsDir: await makeTempDir(),
      beforeRender: (backlog) => {
        backlog.memory.sample();
        interceptApi((path, _init, passOn) => (path.startsWith("/api/stats/memory") && failMemory ? failStats(passOn) : passOn()))(backlog);
      },
    });

    const memory = await screen.findByRole("region", { name: "Память сервера" });
    const retry = await within(memory).findByRole("button", { name: "Повторить" });
    expect(within(memory).getByText(/сбой/)).toBeDefined();

    failMemory = false;
    await app.user.click(retry);
    expect(await within(memory).findByRole("figure", { name: new RegExp(`Сейчас \\S+${NBSP}МиБ`) })).toBeDefined();
    expect(within(memory).queryByText(/сбой/)).toBeNull();
    expect(document.activeElement).toBe(within(memory).getByRole("heading", { name: "Память сервера" }));
  });

  it("фоновый опрос упавшего запроса памяти не прячет сбой и не переключает «Повторить» в «Повторяем…», а нажатие — переключает", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let memoryRequests = 0;
    const app = await renderApp({ "spa/project.md": projectFile("SPA") }, "/stats/cost", routes, {
      transcriptsDir: await makeTempDir(),
      beforeRender: interceptApi((path, _init, passOn) => {
        if (!path.startsWith("/api/stats/memory")) return passOn();
        memoryRequests += 1;
        return memoryRequests === 1 ? failStats(passOn) : new Promise<Response>(() => undefined);
      }),
    });
    const memory = await screen.findByRole("region", { name: "Память сервера" });
    await within(memory).findByRole("button", { name: "Повторить" });

    await vi.advanceTimersByTimeAsync(MEMORY_SAMPLE_INTERVAL_MS);

    expect(memoryRequests).toBe(2);
    expect(within(memory).getByText(/сбой/)).toBeDefined();
    await app.user.click(within(memory).getByRole("button", { name: "Повторить" }));
    expect(within(memory).getByRole("button", { name: "Повторяем…" })).toBeDefined();
  });

  it("каталог расшифровок пуст — вкладка говорит, что расшифровки не найдены", async () => {
    await renderApp({ "spa/project.md": projectFile("SPA") }, "/stats/cost", routes, { transcriptsDir: await makeTempDir() });

    expect(await screen.findByText("Расшифровки Claude Code и Codex не найдены.")).toBeDefined();
  });
});

describe("масштаб графиков", () => {
  const pick = async (app: RenderedApp, chart: string, grain: "неделя" | "день") =>
    app.user.click(within(screen.getByRole("group", { name: `Масштаб графика «${chart}»` })).getByRole("button", { name: grain }));
  const pressed = (panel: HTMLElement, grain: "неделя" | "день") => within(panel).getByRole("button", { name: grain }).getAttribute("aria-pressed");

  it("долг и «Создано» переключаются независимо, у каждого свой ряд, и выбор переживает возврат на вкладку", async () => {
    const app = await renderApp(FILES, "/stats");
    const flow = await screen.findByRole("region", { name: "Долг по неделям" });
    const intake = screen.getByRole("region", { name: "Создано по дням" });

    await pick(app, "Долг", "день");
    await pick(app, "Создано", "неделя");

    expect(screen.getByRole("region", { name: "Долг по дням" })).toBe(flow);
    expect(within(flow).getByRole("figure", { name: `30${NBSP}дней: создано 4, закрыто 1, открыто сейчас 3` })).toBeDefined();
    expect(within(flow).getByText("открыто на конец дня (шкала справа)")).toBeDefined();
    expect(pressed(flow, "день")).toBe("true");
    expect(screen.getByRole("region", { name: "Создано по неделям" })).toBe(intake);
    expect(within(intake).getByRole("figure", { name: new RegExp(`^12${NBSP}недель: создано 4, в среднем .+ в неделю с${NBSP}недели${NBSP}7 сент\\.$`) })).toBeDefined();
    expect(pressed(intake, "неделя")).toBe("true");

    await app.user.click(screen.getByRole("link", { name: "Качество" }));
    await screen.findByRole("region", { name: "Точность проверки" });
    await app.user.click(screen.getByRole("link", { name: "Обзор" }));

    expect(pressed(await screen.findByRole("region", { name: "Долг по дням" }), "день")).toBe("true");
    expect(pressed(screen.getByRole("region", { name: "Создано по неделям" }), "неделя")).toBe("true");
  });

  it.each([
    { refused: "чтение и запись", methods: ["getItem", "setItem"] as const },
    { refused: "только запись", methods: ["setItem"] as const },
  ])("localStorage отказывает ($refused) — масштаб всё равно переключается", async ({ methods }) => {
    const denied = () => {
      throw new DOMException("доступ запрещён", "SecurityError");
    };
    for (const method of methods) vi.spyOn(Storage.prototype, method).mockImplementation(denied);
    const app = await renderApp(FILES, "/stats");
    const flow = await screen.findByRole("region", { name: "Долг по неделям" });

    await pick(app, "Долг", "день");

    expect(pressed(flow, "день")).toBe("true");
  });

  it("localStorage нет вовсе — статистика открывается и масштаб переключается", async () => {
    vi.spyOn(window, "localStorage", "get").mockReturnValue(null as unknown as Storage);
    const app = await renderApp(FILES, "/stats");
    const flow = await screen.findByRole("region", { name: "Долг по неделям" });

    await pick(app, "Долг", "день");

    expect(pressed(flow, "день")).toBe("true");
  });

  it("мусор в сохранённом масштабе — график в своём масштабе по умолчанию", async () => {
    localStorage.setItem("p-backlog.stats.grain.flow", "month");
    await renderApp(FILES, "/stats");

    const flow = await screen.findByRole("region", { name: "Долг по неделям" });
    expect(pressed(flow, "неделя")).toBe("true");
    expect(within(flow).getByRole("figure", { name: new RegExp(`^12${NBSP}недель:`) })).toBeDefined();
  });

  it("точность проверки по дням берёт дневной ряд", async () => {
    const event = (fields: Record<string, unknown>) => JSON.stringify({ via: "check", ...fields });
    const app = await renderApp(
      {
        ...FILES,
        "spa/journal.jsonl": `${[
          event({ at: "2026-09-16T10:00:00+03:00", task: "SPA-1", kind: "candidate", evidence: "source-changed", mode: "changed" }),
          event({ at: "2026-09-17T10:00:00+03:00", task: "SPA-1", kind: "verified", via: "cli" }),
        ].join("\n")}\n`,
      },
      "/stats/quality",
    );
    const accuracy = await screen.findByRole("region", { name: "Точность проверки" });
    expect(within(accuracy).getByRole("figure", { name: `12${NBSP}недель: решено 1, точность на последней неделе с решениями 0%` })).toBeDefined();

    await pick(app, "Точность проверки", "день");

    expect(within(accuracy).getByRole("figure", { name: `30${NBSP}дней: решено 1, точность в последний день с решениями 0%` })).toBeDefined();
    expect(within(accuracy).getByText("30 дней · 20 авг. – 18 сент.")).toBeDefined();
    const accuracyByEvidence = screen.getByRole("region", { name: "Точность по типам кандидатов" });
    expect(within(accuracyByEvidence).getByText("12 недель · 29 июн. – 18 сент.")).toBeDefined();
  });

  it("расход по неделям суммирует 12 недель, а не 30 дней", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const hookRun = (at: string) => JSON.stringify({ at, command: "hook stop", cwd: repo, ms: 120, rssMb: 90, exitCode: 0 });
    const runs = [hookRun("2026-08-01T09:30:00+03:00"), hookRun("2026-09-18T09:30:00+03:00")].join("\n") + "\n";
    const app = await renderApp({ "spa/project.md": projectFile("SPA", [repo]), ".runs.jsonl": runs }, "/p/spa/stats/cost", routes, { transcriptsDir: await makeTempDir() });
    const spend = await screen.findByRole("region", { name: "Расход по дням" });
    expect(within(spend).getByRole("figure", { name: new RegExp(`^За 30${NBSP}дней: .*; запусков хука 1, других команд 0$`) })).toBeDefined();

    await pick(app, "Расход", "неделя");

    expect(screen.getByRole("region", { name: "Расход по неделям" })).toBe(spend);
    expect(within(spend).getByRole("figure", { name: new RegExp(`^За 12${NBSP}недель: .*; запусков хука 2, других команд 0$`) })).toBeDefined();
  });
});

describe("подписи периодов", () => {
  const regionWith = (name: string, period: string) => within(screen.getByRole("region", { name })).getByText(period);

  it("панели «Обзора» подписаны периодом, подпись следует масштабу", async () => {
    const app = await renderApp(FILES, "/stats");
    await screen.findByRole("region", { name: "Долг по неделям" });

    expect(regionWith("Долг по неделям", "12 недель · 29 июн. – 18 сент.")).toBeDefined();
    expect(regionWith("Как закрываются", "12 недель · 29 июн. – 18 сент.")).toBeDefined();
    expect(regionWith("Где болит", "сейчас")).toBeDefined();
    expect(regionWith("Возраст открытых", "сейчас")).toBeDefined();

    await app.user.click(within(screen.getByRole("group", { name: "Масштаб графика «Долг»" })).getByRole("button", { name: "день" }));

    expect(regionWith("Долг по дням", "30 дней · 20 авг. – 18 сент.")).toBeDefined();
  });

  it("подпись берётся из ответа сервера", async () => {
    const shiftedWeeks: StatsAnswer = async (real) => {
      const report = (await (await real()).json()) as StatsReport;
      const periods = { ...report.periods, weeks: { from: "2026-07-06T00:00:00+03:00", to: "2026-09-27T12:00:00+03:00" } };
      return new Response(JSON.stringify({ ...report, periods }), { status: 200, headers: { "content-type": "application/json" } });
    };
    await renderStatsWith(shiftedWeeks);
    await screen.findByRole("region", { name: "Долг по неделям" });

    expect(regionWith("Долг по неделям", "12 недель · 6 июл. – 27 сент.")).toBeDefined();
  });

  it("«Стоимость»: модели за 30 дней, плитки за 7 дней, без расхода нет строки о его начале", async () => {
    await renderApp({ "spa/project.md": projectFile("SPA") }, "/p/spa/stats/cost", routes, { transcriptsDir: await makeTempDir() });
    await screen.findByRole("region", { name: "По моделям" });

    expect(regionWith("По моделям", "30 дней · 20 авг. – 18 сент.")).toBeDefined();
    const lastWeekFigures = screen.getByRole("group", { name: spacedAs("7 дней · 12–18 сент.") });
    expect(within(lastWeekFigures).getByRole("group", { name: "Вызовов CLI" })).toBeDefined();
    expect(screen.queryByText(/Данные о расходе есть с/)).toBeNull();
  });

  it("«Стоимость»: расход с первого дня окна 12 недель — строки о его начале нет", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const transcriptsDir = await makeTempDir();
    const hookTurn = (timestamp: string) => [
      { type: "user", isMeta: true, timestamp, cwd: repo, message: { content: "Stop hook feedback:\nБеклог spa: тест" } },
      { type: "assistant", timestamp, cwd: repo, message: { model: "claude-opus-5", usage: { input_tokens: 1000, output_tokens: 200 } } },
    ];
    await writeFiles(transcriptsDir, {
      "proj1/session.jsonl": [...hookTurn("2026-06-29T09:00:00.000Z"), ...hookTurn("2026-09-18T09:00:00.000Z")].map((line) => JSON.stringify(line)).join("\n") + "\n",
    });
    await renderApp({ "spa/project.md": projectFile("SPA", [repo]) }, "/p/spa/stats/cost", routes, { transcriptsDir });

    expect(await within(await screen.findByRole("region", { name: "По моделям" })).findByRole("rowheader", { name: "claude-opus-5" })).toBeDefined();
    expect(screen.queryByText(/Данные о расходе есть с/)).toBeNull();
  });

  it("«Код»: изменения за 90 дней, плотность — сейчас", async () => {
    await renderApp(FILES, "/stats/code");
    await screen.findByRole("region", { name: "Долг в часто меняемом коде" });

    expect(regionWith("Долг в часто меняемом коде", "90 дней · 21 июн. – 18 сент.")).toBeDefined();
    expect(regionWith("Плотность долга", "сейчас")).toBeDefined();
  });
});

describe("английский язык", () => {
  it("заголовок, вкладки, плитки и тревоги статистики — на английском", async () => {
    await renderApp(FILES, "/stats", routes, { language: "en" });

    expect(await screen.findByRole("heading", { level: 1, name: "Statistics · Projects" })).toBeDefined();
    await waitFor(() => expect(document.title).toBe("Statistics · Projects — Backlog"));
    const tabs = screen.getByRole("navigation", { name: "Statistics sections" });
    expect(within(tabs).getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
    const week = await screen.findByRole("group", { name: /^Last 7\s+days · / });
    expect(within(week).getByText("created 3, closed 1")).toBeDefined();
    const alerts = await screen.findByRole("status", { name: "Alerts" });
    expect(within(alerts).getByText("Urgent tasks have been waiting more than 7 days: 1")).toBeDefined();
  });

  it("быстрый режим хранится в кэше расхода без языка, а в таблице моделей подписан на английском", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const transcriptsDir = await makeTempDir();
    const at = "2026-09-18T09:00:00.000Z";
    await writeFiles(transcriptsDir, {
      "proj1/session.jsonl":
        [
          { type: "user", isMeta: true, timestamp: at, cwd: repo, message: { content: "Stop hook feedback:\nBacklog spa: test" } },
          { type: "assistant", timestamp: at, cwd: repo, message: { model: "claude-opus-5", usage: { input_tokens: 1000, output_tokens: 200, speed: "fast" } } },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n") + "\n",
    });

    const app = await renderApp({ "spa/project.md": projectFile("SPA", [repo]) }, "/p/spa/stats/cost", routes, { transcriptsDir, language: "en" });

    const models = await screen.findByRole("region", { name: "By model" });
    expect(within(models).getByRole("rowheader", { name: "claude-opus-5 (fast mode)" })).toBeDefined();
    const cache = await readFile(join(app.root, ".usage-cache.json"), "utf8");
    expect(cache).toContain('"model":"claude-opus-5:fast"');
    expect(cache).not.toMatch(/[А-Яа-яЁё]/);
  });
});

describe("тревоги", () => {
  it("сбой тревог виден в навигации и над открытым отчётом и исчезает после обновления", async () => {
    let fail = true;
    const app = await renderApp(FILES, "/stats", routes, {
      beforeRender: interceptApi((path, _init, passOn) => (path === "/api/stats/signals" && fail ? failStats(passOn) : passOn())),
    });
    const alerts = await screen.findByRole("status", { name: "Тревоги" });
    expect(within(alerts).getByText("Не удалось загрузить тревоги")).toBeDefined();
    expect(screen.getByRole("link", { name: /Статистика.*Не удалось загрузить тревоги/ })).toBeDefined();
    await screen.findByRole("region", { name: "Долг по неделям" });

    fail = false;
    await act(() => app.emitChange());
    await within(alerts).findByText(/Срочные задачи ждут/);
    expect(screen.queryByText("Не удалось загрузить тревоги")).toBeNull();
    expect(screen.getByRole("link", { name: /тревог: 1/ })).toBeDefined();
  });

  it("блок над вкладками и число у раздела «Статистика»", async () => {
    await renderApp(FILES, "/stats");

    const block = await screen.findByRole("status", { name: "Тревоги" });
    expect(within(block).getByText("Тревоги")).toBeDefined();
    expect(within(block).getByText("Срочные задачи ждут дольше 7 дней: 1")).toBeDefined();
    expect(screen.getByRole("link", { name: /^Статистика/ }).textContent).toContain("1");
    expect(screen.getByRole("link", { name: /тревог: 1/ })).toBeDefined();
  });
});
