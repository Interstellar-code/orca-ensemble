import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar } from "./harness";

test.use({ timezoneId: "UTC" });

const terminal = (page: Page) => page.getByRole("region", { name: "Terminal approval request" });
const open = async (page: Page, scenario: string, width = 480) => {
  const clock = new Date("2026-12-08T14:02:00Z");
  await page.clock.install({ time: clock });
  await openSidebar(page, { width, clock: null, params: { approval: scenario } });
};
const request = (page: Page) => page.evaluate(() => {
  if ("__requestApproval" in window && typeof window.__requestApproval === "function") window.__requestApproval();
});

test("approve the visible plan revision, undo it, then revoke a new grant", async ({ page }) => {
  await open(page, "ungranted");
  const approve = page.getByRole("button", { name: "Approve plan", exact: true });
  await expect(page.getByRole("button", { name: "Confirm and start" })).toBeVisible();
  await expect(page.getByText("Approves exactly sha256:ab12cd34… · expires in 24 h")).toBeVisible();
  await approve.click();
  const granted = page.getByRole("region", { name: "Plan approval" });
  await expect(granted.getByText("Approved for sha256:ab12cd34 · expires 14:02")).toBeVisible();
  await expect(granted.getByText("You approved the plan for this exact revision.")).toBeVisible();
  await expect(granted).toMatchAriaSnapshot(`
    - region "Plan approval":
      - status: Approved for sha256:ab12cd34 · expires 14:02
      - button "Undo"
      - button "Revoke"
      - text: You approved the plan for this exact revision.
  `);
  await expectLook(page, granted, "approval-granted.png");
  await granted.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Approval withdrawn")).toBeVisible();
  await expect(granted.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await approve.click();
  await granted.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Approval withdrawn")).toBeVisible();
});

for (const [scenario, copy] of [
  ["expired", "Approval expired, approve again"],
  ["used", "Started run R8B9E410"],
  ["stale", "The plan changed after approval. Approve the new version."],
  ["undone", "Approval withdrawn"],
] as const) {
  test(`${scenario}: explain why the grant is not available`, async ({ page }) => {
    await open(page, scenario);
    await expect(page.getByText(copy)).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve plan", exact: true })).toHaveCount(scenario === "used" ? 0 : 1);
  });
}

test("a typed refusal does not turn a changed revision into an approval", async ({ page }) => {
  await open(page, "error");
  await page.getByRole("button", { name: "Approve plan", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("The plan changed. Review the current plan and approve again.");
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

for (const [scenario, target] of [["ungranted", "phase 1"], ["unphased", "whole plan"]] as const) {
  test(`a stale ${target} card cannot approve phase 2 of the same bytes`, async ({ page }) => {
    await open(page, scenario);
    const approve = page.getByRole("button", { name: "Approve plan", exact: true });
    await expect(approve).toBeEnabled();
    await expect(page.getByText(`docs/plans/X.md · ${target}`, { exact: true })).toBeVisible();
    await page.evaluate(() => {
      if ("__advanceApprovalPhase" in window && typeof window.__advanceApprovalPhase === "function") window.__advanceApprovalPhase();
    });
    await approve.click();
    await expect(page.getByRole("alert")).toHaveText("The approval is for a different target. Review the current target and approve again.");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(page.getByText("docs/plans/X.md · phase 2", { exact: true })).toBeVisible();
    await expect(approve).toBeEnabled();
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await approve.click();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  });
}

test("a visible grant expires without leaving its brief and can be renewed", async ({ page }) => {
  await open(page, "granted");
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.clock.fastForward(86_401_000);
  await expect(page.getByText("Approval expired, approve again")).toBeVisible();
  await page.getByRole("button", { name: "Approve plan", exact: true }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("a terminal request survives a tab remount and scope changes; Deny clears it", async ({ page }) => {
  await open(page, "terminal");
  await request(page);
  await page.getByRole("button", { name: "Terminal request", exact: true }).click();
  await expect(terminal(page).getByText("A terminal asks to approve docs/plans/X.md · phase 1")).toBeVisible();
  await expect(terminal(page).getByText("482 913")).toBeVisible();
  await expect(terminal(page).getByText(/sha256:ab12cd34/)).toBeVisible();
  await page.getByRole("tab", { name: "Runs" }).click();
  await expect(terminal(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Terminal request", exact: true }).click();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(terminal(page).getByText("482 913")).toBeVisible();
  await expectLook(page, terminal(page), "approval-terminal.png");
  await terminal(page).getByRole("button", { name: "Deny" }).click();
  await expect(terminal(page)).toHaveCount(0);
});

test("a narrow terminal card preserves multiline Send back detail, even without a lead", async ({ page }) => {
  await open(page, "long", 400);
  await request(page);
  await page.getByRole("button", { name: "Terminal request", exact: true }).click();
  await expect(terminal(page).getByText(/docs\/plans\/.{100}/)).toBeVisible();
  const detail = terminal(page).getByText(/Note: Recheck/);
  await expect(detail).toBeVisible();
  expect(await detail.innerText()).toContain("Project project\nNote: Recheck  the board.\n  Compare against");
  await expect(terminal(page).getByRole("button", { name: "Deny" })).toBeVisible();
  await expectNoSideScroll(page);
  await expectLook(page, terminal(page), "approval-terminal-narrow.png");
});
