import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { E2E_BACKLOG_DIR } from "./backlog-dir";
import { createdInOrder, writeServedProject } from "./served-project";

const projectDir = join(E2E_BACKLOG_DIR, "table");

test("открытая по ссылке задача внизу длинной таблицы прокручена в видимую область", async ({ page }) => {
  await writeServedProject(page.request, projectDir, {
    prefix: "TBL",
    tasks: Array.from({ length: 60 }, (_, index) => ({ id: `TBL-${index + 1}`, fields: { title: `Строка ${index + 1}`, created: createdInOrder(index) } })),
  });
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto("/p/table/t/TBL-1");

  const table = page.getByRole("table");
  await expect(table.getByRole("row").last()).toContainText("Строка 1");
  await expect(table.getByRole("link", { name: "Строка 1", exact: true })).toBeInViewport();
});

test("возврат из фильтра вероятности оставляет фокус видимым в низком окне", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 360 });
  await page.goto("/");

  await page.getByRole("button", { name: "Фильтры" }).click();
  const probability = page.getByRole("button", { name: "Вероятность", exact: true });
  await probability.click();
  await page.getByRole("button", { name: "Назад к фильтрам" }).press("Enter");

  await expect(probability).toBeFocused();
  await expect(probability).toBeInViewport();
});

test("таблица на 320px показывает статусы и даёт открыть задачу внизу списка", async ({ page }) => {
  const title = "Проверить синхронизацию задач между рабочими копиями проекта";
  const prefix = "NARROWTASK";
  const lastId = `${prefix}-1001`;
  const lastTitle = `${title} — 1`;
  const epicId = `${prefix}-1234567890123456`;
  await writeServedProject(page.request, join(E2E_BACKLOG_DIR, "narrow-table"), {
    prefix,
    tasks: [
      { id: epicId, fields: { title: "Синхронизация задач", type: "epic", created: createdInOrder(30) } },
      ...Array.from({ length: 30 }, (_, index) => ({
        id: `${prefix}-${1001 + index}`,
        fields: {
          title: `${title} — ${index + 1}`,
          status: index === 0 ? "blocked" : "backlog",
          blockedBy: index === 0 ? "[]" : `[${lastId}]`,
          epic: epicId,
          created: createdInOrder(index),
        },
      })),
    ],
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/p/narrow-table");

  const table = page.getByRole("table");
  const lastRow = table.getByRole("row").last();
  const lastTask = lastRow.getByRole("link", { name: lastTitle, exact: true });
  await expect(lastTask).toBeAttached();
  const sort = page.getByRole("group", { name: "Сортировка" });
  await table.getByRole("button", { name: "Задача", exact: true }).click();
  await sort.getByRole("button", { name: "Приоритет" }).click();
  await expect(page).toHaveURL(/sort=priority/);
  await sort.getByRole("button", { name: "Создана" }).click();
  await expect(page).toHaveURL(/\/p\/narrow-table$/);
  await expect(lastTask).toBeAttached();
  await expect(table.getByText("блокеры", { exact: true }).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  await expect(lastTask).not.toBeInViewport();
  await lastTask.scrollIntoViewIfNeeded();
  await expect(lastRow.getByRole("link", { name: lastId, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(lastRow.getByText("заблокирована", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(lastRow.getByText(epicId, { exact: true })).toBeInViewport({ ratio: 1 });
  await lastTask.click();
  const drawer = page.getByRole("complementary", { name: `Задача ${lastId}` });
  await expect(drawer.getByRole("textbox", { name: "Название задачи" })).toHaveValue(lastTitle);
});
