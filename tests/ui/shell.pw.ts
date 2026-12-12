import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_NOW, SIDEBAR_WIDTHS } from "./harness";

async function openMoreAboveStart(page: Page) {
  const trigger = page.getByRole("button", { name: "More" });
  const tabs = page.getByRole("tablist", { name: "Factory sidebar" });
  const menu = page.getByRole("menu");
  const start = page.getByRole("region", { name: "Start a run" });
  await expect(start).toBeVisible();
  const closed = { trigger: (await trigger.boundingBox())!, tabs: (await tabs.boundingBox())! };

  await trigger.click();
  await expect(menu.getByRole("menuitem", { name: "Teams" })).toBeFocused();
  expect(await trigger.boundingBox()).toEqual(closed.trigger);
  expect(await tabs.boundingBox()).toEqual(closed.tabs);
  const bounds = (await menu.boundingBox())!;
  expect(bounds.x + bounds.width).toBeCloseTo(closed.trigger.x + closed.trigger.width);
  expect(bounds.y).toBeGreaterThanOrEqual(Math.max(closed.tabs.y + closed.tabs.height, closed.trigger.y + closed.trigger.height));
  expect(bounds.y + bounds.height).toBeLessThanOrEqual((await start.boundingBox())!.y);
  await expectNoSideScroll(page);

  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "History" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Teams" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(menu.getByRole("menuitem", { name: "Teams" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(trigger).toBeFocused();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(tabs.getByRole("tab", { name: "Runs" })).toBeFocused();
  await expect(menu).toBeHidden();
  await trigger.click();
  await expect(menu.getByRole("menuitem", { name: "Teams" })).toBeFocused();
  return menu;
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px shell, stubs, More and shared scope`, async ({ page }) => {
    await openSidebar(page, { scenario: "shell-stubs", width, params: { workspace: "long", setup: "problem" } });
    const body = page.locator("body");
    const scope = page.getByRole("checkbox", { name: "All projects" });
    await expect(page.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("The Conductor CLI could not be installed.")).toBeVisible();
    const project = page.locator(".sidebar-project");
    expect(await project.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `shell-${width}.aria.yml` });
    await expectLook(page, body, `shell-${width}.png`);
    for (const tab of ["Overview", "Inbox"]) {
      await page.getByRole("tab", { name: tab }).click();
      const panel = page.getByRole("tabpanel", { name: tab });
      await expect(panel.getByText(/not available yet/i)).toBeVisible();
      await expect(panel.getByRole("button")).toHaveCount(0);
      await expect(panel).toMatchAriaSnapshot({ name: `shell-${tab.toLowerCase()}-${width}.aria.yml` });
      await expectLook(page, body, `shell-${tab.toLowerCase()}-${width}.png`);
    }
    await page.getByRole("tab", { name: "Approvals" }).click();
    await expect(page.getByRole("tabpanel", { name: "Approvals" })
      .getByRole("heading", { name: "Nothing waiting on you" })).toBeVisible();
    await page.getByRole("tab", { name: "Runs" }).click();
    const menu = await openMoreAboveStart(page);
    await expect(menu).toMatchAriaSnapshot({ name: `shell-menu-${width}.aria.yml` });
    await expectLook(page, body, `shell-menu-${width}.png`);
    await page.getByRole("menuitem", { name: "Teams" }).click();
    await expect(page.getByRole("heading", { name: "Teams" })).toBeVisible();
    await scope.check();
    await expect(scope).toBeEnabled();
    await expect(page.getByRole("region", { name: "Teams" }).getByText("Workspace preset", { exact: true })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `shell-teams-${width}.aria.yml` });
    await expectLook(page, body, `shell-teams-${width}.png`);
    await expect(scope).toBeChecked();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
    await expect(scope).toBeChecked();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "History" }).click();
    await expect(page.getByText("50 of 128 closed runs")).toBeVisible();
    await expect(scope).toBeChecked();
    await expectNoSideScroll(page);
    await expect(page.getByRole("region", { name: "History" })).toMatchAriaSnapshot(`
      - region "History":
        - button "Back"
        - heading "History"
    `);
    if (process.platform === "darwin") {
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`shell-history-${width}.png`);
    }
  });

  test(`${width}px light More stays above Start`, async ({ page }) => {
    await openSidebar(page, { scenario: "shell-stubs", width, theme: "light" });
    const menu = await openMoreAboveStart(page);
    await menu.getByRole("menuitem", { name: "History" }).click();
    await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  });

  test(`${width}px bootstrap, error and no focused workspace`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-no-project", width, params: { state: "error" }, waitUntilReady: false });
    const body = page.locator("body");
    await expect(page.getByRole("alert")).toContainText("The sidebar state did not answer.");
    await expect(body).toMatchAriaSnapshot({ name: `shell-error-${width}.aria.yml` });
    await expectLook(page, body, `shell-error-${width}.png`);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `shell-no-project-${width}.aria.yml` });
    await expectLook(page, body, `shell-no-project-${width}.png`);
  });
  test(`${width}px delayed bootstrap dispatches no History until scope resolves`, async ({ page }) => {
    await openSidebar(page, { scenario: "shell-stubs", width, params: { state: "held" }, waitUntilReady: false });
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "History" }).click();
    await expect(page.getByRole("status")).toContainText("Loading");
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeDisabled();
    expect(await historyRequests(page)).toEqual([]);
    await expectNoSideScroll(page);
    await expect(page.locator("body")).toMatchAriaSnapshot({ name: `shell-bootstrap-${width}.aria.yml` });
    await expectLook(page, page.locator("body"), `shell-bootstrap-${width}.png`);
    await page.evaluate(() => (window as unknown as { __releaseSidebarState(): void }).__releaseSidebarState());
    await expect(page.getByText("50 of 128 closed runs")).toBeVisible();
  });
}

function historyRequests(page: Page) {
  return page.evaluate(() => {
    if ("__archiveRequests" in window && Array.isArray(window.__archiveRequests)) return window.__archiveRequests;
    throw new Error("Missing History request recorder.");
  });
}

test("focus invalidation hides old History until the replacement scope resolves", async ({ page }) => {
  await openSidebar(page, { tab: "History", scenario: "shell-stubs", params: { archive: "scope" } });
  await expect(page.getByText("2 of 2 closed runs")).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as { __holdSidebarState(): void; __setFocus(value: string): void };
    host.__holdSidebarState();
    host.__setFocus("other");
  });
  await expect(page.getByText("2 of 2 closed runs")).toHaveCount(0);
  await expect(page.locator(".sidebar-project")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Loading");
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "shell-unresolved.aria.yml" });
  await expectLook(page, page.locator("body"), "shell-unresolved.png");
  expect(await historyRequests(page)).toHaveLength(1);
  await page.evaluate(() => (window as unknown as { __releaseSidebarState(): void }).__releaseSidebarState());
  await expect(page.getByText("1 of 1 closed runs")).toBeVisible();
  expect(await historyRequests(page)).toEqual([
    { projectId: "project", scope: "all", status: "closed", limit: 50 },
    { projectId: "other-project", scope: "all", status: "closed", limit: 50 },
  ]);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(async () => (await historyRequests(page)).length).toBe(3);
});

test("End unpins the session without closing the active run", async ({ page }) => {
  await openSidebar(page, { scenario: "runs" });
  const workspace = page.getByRole("region", { name: "This workspace" });
  await expect(workspace).toContainText("Keyboard shortcuts help");
  await page.getByRole("button", { name: "All runs", exact: true }).click();
  const active = page.getByRole("region", { name: "All runs" });
  await expect(active.getByRole("link", { name: /Keyboard shortcuts help/ })).toHaveCount(0);
  await workspace.getByRole("button", { name: "End", exact: true }).click();
  await expect(workspace.getByText("No team run in this workspace.")).toBeVisible();
  await expect(active.getByRole("link", { name: /Keyboard shortcuts help/ })).toBeVisible();
});

test("the minute refresh rolls Ended today over at local midnight", async ({ page }) => {
  await page.clock.install({ time: SIDEBAR_NOW });
  await openSidebar(page, { scenario: "runs" });
  const ended = page.getByRole("region", { name: "Ended today" });
  await expect(ended.getByRole("heading")).toHaveText("Ended today · 3");
  await page.clock.setFixedTime(new Date("2026-12-09T00:00:01Z"));
  await page.clock.fastForward(61_000);
  await expect(ended.getByRole("heading")).toHaveText("Ended today · 0");
  expect(await page.evaluate(() => {
    if (!("__runsRequests" in window) || !Array.isArray(window.__runsRequests)) throw new Error("Missing Runs request recorder.");
    return window.__runsRequests.filter((query) => query.endedAfter !== undefined).at(-1);
  })).toEqual({ scope: "all", status: "closed", projectId: "project", limit: 50, endedAfter: "2026-12-09T00:00:00.000Z" });
});
