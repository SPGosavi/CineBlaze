import { test, expect, type Page } from "@playwright/test";

/**
 * CI runs with dummy API keys, so TMDB calls fail there. These checks stay
 * on what renders either way: the page shell, a loaded profile or the
 * load-failure panel, and URL-driven filters.
 */
async function expectProfileOrFailure(page: Page, name: RegExp) {
  await expect(
    page
      .getByRole("heading", { level: 1, name })
      .or(page.getByRole("heading", { name: /couldn't load this person/i }))
      .first()
  ).toBeVisible({ timeout: 15000 });
}

test.describe("Person pages", () => {
  test("renders a person page, or a load failure instead of a 404", async ({
    page,
  }) => {
    // 525 = Christopher Nolan on TMDB.
    await page.goto("/person/525?role=directing");
    await expectProfileOrFailure(page, /christopher nolan/i);

    const oldest = page.getByRole("radio", { name: "Oldest" });
    if (await oldest.isVisible().catch(() => false)) {
      await oldest.click();
      await expect(page).toHaveURL(/f_sort=oldest/);
    }
  });

  test("resolves a name to the person page when TMDB is reachable", async ({
    page,
  }) => {
    await page.goto("/person?name=Christopher%20Nolan&role=directing");
    await expect(
      page
        .getByRole("heading", { level: 1, name: /christopher nolan/i })
        .first()
    ).toBeVisible({ timeout: 15000 });
    if (!/\/person\/525/.test(page.url())) {
      await expect(
        page.getByRole("heading", { name: /couldn't load this person/i })
      ).toBeVisible();
    }
  });

  test("shows not found for an invalid person id", async ({ page }) => {
    await page.goto("/person/not-a-number");
    // The not-found UI streams in after the loading skeleton.
    await expect(page.locator("body")).toContainText(
      /(not found|404|doesn't exist|could not find)/i,
      { timeout: 15000 }
    );
  });
});
