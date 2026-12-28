import { expect, test } from "@playwright/test";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { E2E_BACKLOG_DIR } from "./backlog-dir";
import { untilServerSees, writeProjectFile, writeTaskFile } from "./served-project";

const SEVEN_TABS_TIMEOUT_MS = process.platform === "darwin" && process.arch === "x64" ? 120_000 : 60_000;

const projectDir = join(E2E_BACKLOG_DIR, "spa");

async function writeTask(id: string, title: string): Promise<void> {
  await mkdir(projectDir, { recursive: true });
  await writeTaskFile(projectDir, { id, fields: { title }, body: "Описание." });
}

async function resetProject(): Promise<void> {
  await mkdir(projectDir, { recursive: true });
  for (const file of await readdir(projectDir)) await rm(join(projectDir, file), { force: true, maxRetries: 5, retryDelay: 100 });
  await writeProjectFile(projectDir, "SPA");
}

test("задача, созданную агентом в каталоге, видно без перезагрузки страницы", async ({ page }) => {
  await resetProject();
  await writeTask("SPA-1", "Первая задача");
  await untilServerSees(page.request, projectDir);

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Первая задача" })).toBeVisible();

  await writeTask("SPA-2", "Прилетела из каталога");

  await expect(page.getByRole("link", { name: "Прилетела из каталога" })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("listitem").filter({ has: page.getByRole("link", { name: /spa/ }) })).toContainText("2");
});

test("семь вкладок делят одну ленту: все загружаются, изменения доходят до каждой и после закрытия ведущей", async ({ context }) => {
  const TABS = 7;
  test.setTimeout(SEVEN_TABS_TIMEOUT_MS);
  await resetProject();
  await writeTask("SPA-3", "Много вкладок");
  await untilServerSees(context.request, projectDir);

  const pages = [];
  for (let tab = 0; tab < TABS; tab += 1) {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Много вкладок" })).toBeVisible();
    pages.push(page);
  }

  await writeTask("SPA-4", "Увидят все вкладки");
  for (const page of pages) await expect(page.getByRole("link", { name: "Увидят все вкладки" })).toBeVisible({ timeout: 10_000 });

  const [leader, ...followers] = pages;
  await leader?.close();
  await writeTask("SPA-5", "Лента пережила ведущую");
  for (const page of followers) await expect(page.getByRole("link", { name: "Лента пережила ведущую" })).toBeVisible({ timeout: 10_000 });
});

test("после смены ведущей вкладки статистика догоняет правку между подключениями", async ({ page, context }) => {
  await resetProject();
  await writeTask("SPA-1", "Первая задача");
  await untilServerSees(context.request, projectDir);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Первая задача" })).toBeVisible();

  const follower = await context.newPage();
  const connect: PromiseWithResolvers<void> = Promise.withResolvers();
  await follower.route("**/api/events", async (route) => {
    await connect.promise;
    await route.continue();
  });
  await follower.goto("/p/spa/stats");
  await expect(follower.getByRole("figure", { name: /открыто сейчас 1$/ })).toBeVisible();

  try {
    await page.close();
    await writeTask("SPA-2", "Между подключениями");
    await untilServerSees(context.request, projectDir);
  } finally {
    connect.resolve();
  }
  await expect(follower.getByRole("figure", { name: /открыто сейчас 2$/ })).toBeVisible();
});
