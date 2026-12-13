import { expect, test, type Page, type Response } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { E2E_BACKLOG_DIR } from "./backlog-dir";
import { collectCspViolations } from "./csp-violations";
import { writeServedProject } from "./served-project";

const projectDir = join(E2E_BACKLOG_DIR, "grain");

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

const PERIOD_CAPTIONS = [
  ["/stats", /^12\s+недель · /],
  ["/stats/code", /^90\s+дней · /],
  ["/stats/quality", /^12\s+недель · /],
  ["/stats/effect", /^12\s+недель · /],
  ["/stats/cost", /^30\s+дней · /],
] as const;

test.beforeEach(({ request }) =>
  writeServedProject(request, projectDir, {
    prefix: "GRN",
    tasks: [{ id: "GRN-1", fields: { title: "Масштаб графика", created: new Date().toISOString() }, body: "Описание." }],
  }),
);

test("прямой переход к эффекту укладывается в бюджет JavaScript без списка задач", async ({ page }) => {
  const scriptBudgetBytes = 1050 * 1024;
  const scripts: Response[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.endsWith(".js")) scripts.push(response);
  });
  await page.goto("/p/grain/stats/effect");
  await expect(page.getByRole("region", { name: "Эффективность" })).toBeVisible();
  const sizes = await Promise.all(scripts.map(async (response) => (await response.body()).byteLength));
  expect(sizes.reduce((total, size) => total + size, 0)).toBeLessThan(scriptBudgetBytes);
});

test("переход с Кода загружает Эффект проекта до получения модуля графиков", async ({ page }) => {
  await page.route("**/api/events", (route) => route.fulfill({ status: 204 }));
  await page.goto("/p/grain/stats/code");
  const link = page.locator('main a[href="/p/grain/stats/effect"]');
  await expect(link).toBeVisible();
  const releaseModule: PromiseWithResolvers<void> = Promise.withResolvers();
  const moduleBlocked: PromiseWithResolvers<void> = Promise.withResolvers();
  await page.route("**/assets/EffectTab-*.js", async (route) => {
    moduleBlocked.resolve();
    await releaseModule.promise;
    await route.continue();
  });
  const reportPath = "/api/stats/effect";
  const requestedProjects: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === reportPath) requestedProjects.push(url.searchParams.get("project") ?? "");
  });
  const report = page.waitForResponse((response) => new URL(response.url()).pathname === reportPath, { timeout: 5000 });
  try {
    await link.click();
    const [response] = await Promise.all([report, moduleBlocked.promise]);
    expect(response.ok()).toBe(true);
  } finally {
    releaseModule.resolve();
  }
  await expect(page.getByRole("region", { name: "Эффективность" })).toBeVisible();
  expect(requestedProjects).toEqual(["grain"]);
});

test("вторая вкладка получает отчёт проекта до завершения загрузки настроек", async ({ page, context }) => {
  await page.goto("/p/grain/stats/effect");
  await expect(page.getByRole("region", { name: "Эффективность" })).toBeVisible();

  const follower = await context.newPage();
  const settings: PromiseWithResolvers<void> = Promise.withResolvers();
  await follower.route("**/api/settings", async (route) => {
    await settings.promise;
    await route.continue();
  });
  const report = follower.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/stats/cost" && url.searchParams.get("project") === "grain";
  });
  try {
    await follower.goto("/p/grain/stats/cost", { waitUntil: "domcontentloaded" });
    expect((await report).ok()).toBe(true);
  } finally {
    settings.resolve();
  }
  await expect(follower.getByRole("region", { name: "Расход по дням" })).toBeVisible();
});

test("масштаб «неделя / день» переключается на 320px без нарушений CSP и горизонтальной прокрутки", async ({ page }) => {
  const violations = await collectCspViolations(page);
  await page.setViewportSize({ width: 320, height: 900 });

  await page.goto("/stats");
  await page.getByRole("group", { name: "Масштаб графика «Долг»" }).getByRole("button", { name: "день" }).click();
  const daily = page.getByRole("region", { name: "Долг по дням" });
  await expect(daily.getByRole("figure", { name: /^30\s+дней: создано [1-9]/ })).toBeVisible();
  await expect(daily.getByText(/^30\s+дней · /)).toBeVisible();
  await expect(daily.locator(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value").first()).toBeVisible();
  expect(await horizontalOverflow(page)).toBe(0);

  await page.goto("/stats/cost");
  await page.getByRole("group", { name: "Масштаб графика «Расход»" }).getByRole("button", { name: "неделя" }).click();
  await expect(page.getByRole("region", { name: "Расход по неделям" }).getByRole("figure", { name: /^За 12\s+недель: / })).toBeVisible();
  expect(await horizontalOverflow(page)).toBe(0);

  await page.reload();
  await expect(page.getByRole("region", { name: "Расход по неделям" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await violations.settled()).toEqual([]);
});

test("подписи периодов видны на 320px на каждой вкладке статистики без горизонтальной прокрутки", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });

  for (const [path, caption] of PERIOD_CAPTIONS) {
    await page.goto(path);
    await expect(page.getByText(caption).first()).toBeVisible();
    expect(await horizontalOverflow(page)).toBe(0);
  }
});

const CHART_REGIONS = [
  ["/stats", ["Долг по неделям", "Создано по дням"]],
  ["/stats/quality", ["Точность проверки"]],
  ["/stats/effect", ["Эффективность"]],
  ["/stats/cost", ["Расход по дням", "Память сервера"]],
] as const;

for (const width of [1280, 460, 375]) {
  test(`графики статистики имеют общую высоту на ${width}px`, async ({ page }) => {
    const at = new Date().toISOString();
    const candidate = { at, task: "GRN-1", via: "check", kind: "candidate", evidence: "source-changed", mode: "changed", model: "gpt-5" };
    await writeFile(join(projectDir, "journal.jsonl"), `${JSON.stringify(candidate)}\n`);
    await page.setViewportSize({ width, height: 900 });

    const sizes: { width: number; height: number }[] = [];
    for (const [path, names] of CHART_REGIONS) {
      await page.goto(path);
      for (const name of names) {
        const figure = page.getByRole("region", { name, exact: true }).getByRole("figure");
        const plot = figure.locator(".recharts-surface");
        const size = await figure.locator(".recharts-responsive-container").evaluate((container) => {
          const box = container.getBoundingClientRect();
          return { width: Math.round(box.width), height: Math.round(box.height) };
        });
        await expect(plot).toHaveAttribute("width", String(size.width));
        await expect(plot).toHaveAttribute("height", String(size.height));
        sizes.push(size);
      }
      expect(await horizontalOverflow(page)).toBe(0);
      if (width !== 1280 && path === "/stats/quality") {
        const table = page.getByRole("region", { name: "Точность по типам кандидатов" }).getByRole("region", { name: /^Таблица/ });
        const row = table.getByRole("row", { name: /^код изменился/ });
        await expect(row.getByRole("rowheader", { name: "код изменился" })).toBeVisible();
        await expect(row.getByText("Кандидатов", { exact: true })).toBeVisible();
        expect(await table.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      }
    }
    expect(new Set(sizes.map(({ height }) => height)).size).toBe(1);
    expect(new Set(sizes.map(({ width: chartWidth }) => chartWidth)).size).toBe(width === 1280 ? 2 : 1);
  });
}
