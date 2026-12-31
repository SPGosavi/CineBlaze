import { test, expect } from "@playwright/test";

test.describe("Genre browse", () => {
  test("opens a genre page from Discover and applies a decade filter", async ({
    page,
  }) => {
    await page.goto("/");
    const genreLink = page
      .getByRole("region", { name: /browse by genre/i })
      .getByRole("link", { name: "Action" });
    await genreLink.click();

    await expect(page).toHaveURL(/\/genre\/action/);
    await expect(
      page.getByRole("heading", { level: 1, name: /action/i })
    ).toBeVisible();

    await page.getByRole("radio", { name: "2010s" }).click();
    await expect(page).toHaveURL(/decade=2010s/);
    await expect(page.getByRole("radio", { name: "2010s" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  test("returns 404 for an unknown genre", async ({ page }) => {
    const response = await page.goto("/genre/telenovela");
    expect(response?.status()).toBe(404);
  });
});
