import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "quantInvestorProfile",
      JSON.stringify({ id: "bogle", updatedAt: "2026-07-29T00:00:00.000Z" })
    );
  });
  await page.goto("/");
});

test("main page and guide are keyboard accessible", async ({ page }) => {
  await expect(page.getByRole("heading", { name: /감이 아니라/ })).toBeVisible();
  await page.getByRole("button", { name: "현재 페이지 가이드 열기" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: "가이드 닫기" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "현재 페이지 가이드 열기" })
  ).toBeFocused();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("mobile navigation remains reachable without a viewport overflow", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "mobile project only");
  const navigation = page.getByRole("navigation", { name: "주요 메뉴" });
  await expect(navigation).toBeVisible();
  await expect(page.getByRole("button", { name: "현재 페이지 가이드 열기" }))
    .toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
});

test("screener offers only one-country market choices", async ({ page }) => {
  await page.locator(".main-navigation button").nth(1).click();
  const marketButtons = page.locator(".market-switcher button");
  await expect(marketButtons).toHaveCount(2);
  const labels = await marketButtons.allTextContents();
  expect(labels.join(" ")).not.toContain("한국 + 미국");
});
