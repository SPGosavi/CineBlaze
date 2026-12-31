import { test, expect } from "@playwright/test";

test.describe("Person pages", () => {
  test("shows a director's filmography and filters it", async ({ page }) => {
    // 525 = Christopher Nolan on TMDB.
    await page.goto("/person/525?role=directing");

    await expect(
      page.getByRole("heading", { level: 1, name: /christopher nolan/i })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /filmography/i })
    ).toBeVisible();

    await page.getByRole("radio", { name: "Oldest" }).click();
    await expect(page).toHaveURL(/f_sort=oldest/);
  });

  test("resolves a name to the person page", async ({ page }) => {
    await page.goto("/person?name=Christopher%20Nolan&role=directing");
    await expect(page).toHaveURL(/\/person\/525/);
  });
});
