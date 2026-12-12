import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openArchive, setFocus } from "./harness";

// Browser checks of the panel's History tab (F2 UI, PR #24) on the panel harness: dev/fake-orca.js serves 128 archived
// runs in pages of 50 through api.runs and opens a report through api.openReport. Sidebar width, 480 px.

const rows = (page: Page) => page.getByRole("button", { name: /^(Done|Partly done|Cancelled|Failed|Unknown) / });
const status = (page: Page) => page.getByRole("status");
const requests = (page: Page) => page.evaluate(() => (window as unknown as { __archiveRequests: unknown[] }).__archiveRequests);

test("first page: 50 newest runs, the count, and Load more", async ({ page }) => {
  await openArchive(page);
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await expect(rows(page)).toHaveCount(50);
  await expect(rows(page).first()).toHaveAccessibleName(/^Done Rebrand Ensemble to Conductor Conductor · ended Dec 8, 04:35 PM 1\/1 done$/);
  await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();
  await expectNoSideScroll(page);
  await expectLook(page, page.locator("body"), "archive-first-page.png");
});

test("rows whose record moved to the archive folder carry a muted Archived tag next to the outcome badge", async ({ page }) => {
  await openArchive(page);
  // The two newest runs are live: no tag. Later ones are archived: the tag shows and the outcome badge stays.
  await expect(rows(page).first()).not.toContainText("Archived");
  await expect(rows(page).nth(2)).toContainText("Archived");
  await expect(rows(page).nth(2)).toContainText("Done");
  await expect(rows(page).nth(2)).toHaveAccessibleName(/^Done Retry flaky e2e specs once Archived Conductor/);
  await expectNoSideScroll(page);
  await expectLook(page, rows(page).nth(2), "archive-row-archived-tag.png");
});

test("every outcome has its label", async ({ page }) => {
  await openArchive(page);
  for (const label of ["Done", "Partly done", "Cancelled", "Failed", "Unknown"]) {
    await expect(page.getByRole("button", { name: new RegExp(`^${label} `) }).first()).toBeVisible();
  }
});

test("Load more pages through all 128 runs with the worker's cursors", async ({ page }) => {
  await openArchive(page);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(status(page)).toHaveText("100 of 128 closed runs");
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(status(page)).toHaveText("128 of 128 closed runs");
  await expect(rows(page)).toHaveCount(128);
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  expect(await requests(page)).toEqual([
    { scope: "all", status: "closed", limit: 50, projectId: "project" },
    { scope: "all", status: "closed", limit: 50, projectId: "project", cursor: "fixture-middle" },
    { scope: "all", status: "closed", limit: 50, projectId: "project", cursor: "fixture-tail" },
  ]);
});

test("Load more is disabled while the next page loads", async ({ page }) => {
  await openArchive(page, "hold-next");
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("button", { name: /Load/ })).toBeDisabled();
  await page.keyboard.press("g");
  await expect(status(page)).toHaveText("100 of 128 closed runs");
});

test("no archived runs: the empty message", async ({ page }) => {
  await openArchive(page, "empty");
  await expect(page.getByText("No closed runs yet.")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test("the first page fails, then Retry loads it", async ({ page }) => {
  await openArchive(page, "initial-error");
  await expect(page.getByRole("alert")).toHaveText("Could not load history: the worker did not answer.");
  await expect(rows(page)).toHaveCount(0);
  await expectLook(page, page.locator("body"), "archive-error.png");
  await page.getByRole("button", { name: "Retry" }).last().click();
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the next page fails, keeps the first page, then Retry loads it", async ({ page }) => {
  await openArchive(page, "next-error");
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("alert")).toHaveText("Could not load more closed runs.");
  await expect(rows(page)).toHaveCount(50);
  await page.getByRole("button", { name: "Retry" }).last().click();
  await expect(status(page)).toHaveText("100 of 128 closed runs");
});

test("while the first page loads, it says so and shows no rows", async ({ page }) => {
  await openArchive(page, "loading");
  await expect(status(page)).toHaveText("Loading history…");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText("No closed runs yet")).toHaveCount(0);
});

test("opening a live closed run shows its normal report", async ({ page }) => {
  await openArchive(page);
  await rows(page).first().click();
  await expect(page).toHaveURL(/run-harness\.html\?run=RARC001/);
  await expect(page.getByRole("banner")).not.toContainText("Archived · read only");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Rebrand Ensemble to Conductor");
});

test("opening an archived run shows its read-only report", async ({ page }) => {
  await openArchive(page);
  await rows(page).nth(2).click();
  await expect(page).toHaveURL(/run-harness\.html\?run=RARC003/);
  await expect(page.getByRole("banner")).toContainText("Archived · read only");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Retry flaky e2e specs once");
});

test("a run whose workspace is gone says so and stays in the list", async ({ page }) => {
  await openArchive(page, "workspace-missing");
  await expect(status(page)).toHaveText("3 of 3 closed runs");
  await page.getByRole("button", { name: /^Done Retry flaky e2e specs once Archived Conductor/ }).click();
  await expect(page.getByText("This run's workspace no longer exists.")).toBeVisible();
  await expect(page).toHaveURL(/panel-harness\.html/);
});

test("History follows project focus and shares All projects with Runs", async ({ page }) => {
  await openArchive(page, "scope");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "history-project-scope.aria.yml" });
  await expect(rows(page).filter({ hasText: "Other" })).toHaveCount(0);
  await expectLook(page, page.locator("body"), "history-project-scope.png");
  await setFocus(page, "feature");
  await expect(rows(page)).toHaveCount(2);
  await setFocus(page, "other");
  await expect(rows(page)).toHaveCount(1);
  await setFocus(page, "none");
  await expect(page.getByRole("region", { name: "History" }).getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "history-no-focused-project.aria.yml" });
  await expectLook(page, page.locator("body"), "history-no-focused-project.png");
  const before = (await requests(page) as unknown[]).length;
  await page.waitForTimeout(500);
  expect((await requests(page) as unknown[]).length).toBe(before);
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).filter({ hasText: "Other" })).toHaveCount(1);
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "history-all-projects.aria.yml" });
  await expectLook(page, page.locator("body"), "history-all-projects.png");
  const globalRequests = (await requests(page) as unknown[]).length;
  await setFocus(page, "main");
  await expect(rows(page)).toHaveCount(3);
  expect((await requests(page) as unknown[]).length).toBe(globalRequests);
  await page.getByRole("tab", { name: "Runs" }).click();
  await expect(page.getByRole("checkbox", { name: "All projects" })).toBeChecked();
});

test("a pending History page cannot return after changing scope", async ({ page }) => {
  await openArchive(page, "hold-next");
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.getByRole("button", { name: "Load more" }).click();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.keyboard.press("g");
  await expect(status(page)).toHaveText("50 of 128 closed runs");
});

test("a failed pending History page cannot surface in the new scope", async ({ page }) => {
  await openArchive(page, "hold-error");
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.getByRole("button", { name: "Load more" }).click();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.keyboard.press("g");
  await page.waitForTimeout(500);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("global History keeps loaded pages when focus moves", async ({ page }) => {
  await openArchive(page, "paged");
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(status(page)).toHaveText("50 of 128 closed runs");
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(status(page)).toHaveText("100 of 128 closed runs");
  const count = (await requests(page) as unknown[]).length;
  await setFocus(page, "other");
  await expect(status(page)).toHaveText("100 of 128 closed runs");
  expect((await requests(page) as unknown[]).length).toBe(count);
});

test("no focused project is distinct from an empty global History", async ({ page }) => {
  await openArchive(page, "empty");
  await expect(page.getByText("No closed runs yet.")).toBeVisible();
  await setFocus(page, "none");
  await expect(page.getByRole("region", { name: "History" }).getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(page.getByText("No closed runs yet.")).toBeVisible();
});
