// SPDX-License-Identifier: MIT
import { test, expect, app, button, nested, check_shell, shell_command } from "./guest.mjs";

test("Packages updates, installs, opens and removes what apk manages", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await check_shell(page, desk);
  // Nobody asked for the pictures, so they go with the guide.
  await shell_command(page, term, "apk del -q guide-pictures; clear; packages &");
  const packages = nested(desk, "Packages");
  const row = (name) => packages.locator(`tr[data-name="${name}"]`);
  const status = packages.getByRole("status");
  const details = packages.getByRole("complementary", { name: "Package details" });
  await expect(status).toContainText("installed,");
  await expect(row("quotes")).toContainText("Read a few good quotations");
  await expect(row("guide")).toContainText("Update");

  await button(packages, "Updates 1").click();
  await expect(packages.locator("tbody tr")).toHaveCount(1);
  await row("guide").click();
  await expect(details).toContainText("1.0-r0 → 1.1-r0");
  await expect(details).toContainText("Removing it also removes guide-pictures.");
  await button(packages, "Update all").click();
  await expect(status).toHaveText("Everything is up to date");
  await expect(button(packages, "Update all")).toBeHidden();
  await button(packages, "All").click();
  await expect(row("guide")).toContainText("Installed");

  await row("quotes").click();
  await expect(details).toContainText("Also installs quotes-data");
  await button(details, "Install").click();
  await expect(status).toHaveText("Installed quotes");
  await button(details, "Open").click();
  await expect(nested(desk, "quotes.txt").locator("body")).toContainText("Simplicity");
  await button(desk.locator("article.active"), "Close pane").click();

  await button(details, "quotes-data").click();
  await expect(details).toContainText("Needed by");
  await expect(button(details, "Remove")).toBeDisabled();
  await button(details, "quotes").click();
  await expect(details).toContainText("Removing it also removes quotes-data.");
  await button(details, "Remove").click();
  await expect(details).toContainText("Remove quotes and quotes-data?");
  await details.locator(".decision").getByRole("button", { name: "Remove" }).click();
  await expect(status).toHaveText("Removed quotes");
  await expect(row("quotes-data")).not.toContainText("Installed");

  // The terminal and the app change the same database.
  await shell_command(page, term, "clear; cat /usr/share/guide.txt; apk info -e quotes || echo gone");
  await expect(term.locator(".xterm-rows")).toContainText("Guide 1.1-r0");
  await expect(term.locator(".xterm-rows")).toContainText("gone");
});

test("Packages says when a pinned version stays behind", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await check_shell(page, desk);
  await shell_command(page, term, "apk add guide=1.0-r0 && packages guide &");
  const packages = nested(desk, "Packages");
  const details = packages.getByRole("complementary", { name: "Package details" });
  await button(details, "Update").click();
  await expect(packages.getByRole("status")).toHaveText("apk kept the installed version of guide");
});

test("Packages opens on a name and says when a server is out of reach", async ({ page }) => {
  await page.goto("/");
  const desk = app(page);
  const term = nested(desk, "Terminal");
  await check_shell(page, desk);
  await shell_command(
    page,
    term,
    "echo http://127.0.0.1:9/Packages.adb > /etc/apk/repositories; packages busybox &",
  );
  const packages = nested(desk, "Packages");
  await expect(packages.getByRole("status")).toContainText("Can’t reach the package server");
  const details = packages.getByRole("complementary", { name: "Package details" });
  await expect(details.locator("#title")).toHaveText("busybox");
  await expect(details).toContainText("Lowland itself");
  await expect(button(details, "Remove")).toBeDisabled();
});
