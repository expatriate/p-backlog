import { expect, test } from "@playwright/test";
import { join } from "node:path";
import { E2E_BACKLOG_DIR } from "./backlog-dir";
import { writeServedProject } from "./served-project";

test("свёрнутая навигация запоминается и даёт выбрать проект с клавиатуры", async ({ page }) => {
  await writeServedProject(page.request, join(E2E_BACKLOG_DIR, "nav-compact"), { prefix: "NVC" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  const navigation = page.getByRole("navigation", { name: "Навигация" });
  const collapse = navigation.getByRole("button", { name: "Свернуть навигацию" });
  await collapse.focus();
  await collapse.press("Enter");
  const expand = navigation.getByRole("button", { name: "Развернуть навигацию" });
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(navigation.getByRole("link", { name: "Статистика" })).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Задачи" })).toBeVisible();
  await expect(navigation.getByRole("link", { name: "nav-compact" })).toBeHidden();

  const picker = navigation.getByRole("button", { name: "Выбрать проект" });
  await picker.focus();
  await picker.press("Enter");
  const projectSearch = navigation.getByRole("searchbox", { name: "Найти проект" });
  await expect(projectSearch).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await picker.press("Enter");
  await projectSearch.fill("nav-compact");
  await navigation.getByRole("link", { name: "nav-compact" }).press("Enter");
  await expect(page).toHaveURL(/\/p\/nav-compact$/);
  await expect(picker).toBeFocused();

  await page.reload();
  await expect(expand).toBeVisible();
  await expect(navigation.getByRole("link", { name: "nav-compact" })).toBeHidden();
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(picker).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expand.click();
  await expect(navigation.getByRole("link", { name: "nav-compact" })).toBeVisible();
});

test("прокрутка проявляет полосу и не сдвигает содержимое", async ({ page }) => {
  await writeServedProject(page.request, join(E2E_BACKLOG_DIR, "nav-scroll"), {
    prefix: "NVS",
    tasks: Array.from({ length: 28 }, (_, index) => ({ id: `NVS-${index + 1}`, fields: { title: `Задача ${index + 1}` } })),
  });
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/p/nav-scroll");
  const list = page.getByRole("main").locator("[data-quiet-scrollbar]").first();
  await expect.poll(() => list.evaluate((area) => area.scrollHeight - area.clientHeight)).toBeGreaterThan(200);
  const thumbColor = () =>
    list.evaluate((area) => {
      if (CSS.supports("selector(::-webkit-scrollbar)")) return getComputedStyle(area, "::-webkit-scrollbar-thumb").backgroundColor;
      return getComputedStyle(area).scrollbarColor;
    });
  const before = await thumbColor();
  const clientWidth = await list.evaluate((area) => area.clientWidth);

  await list.evaluate((area) => area.scrollTo(0, 100));
  await expect.poll(() => list.evaluate((area) => area.scrollTop)).toBe(100);
  await expect.poll(thumbColor).not.toBe(before);
  await expect.poll(thumbColor).toBe(before);
  await list.hover();
  await expect.poll(thumbColor).not.toBe(before);
  expect(await list.evaluate((area) => area.clientWidth)).toBe(clientWidth);
});
