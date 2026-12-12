import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { APPROVALS_DESIGN_FIXTURES, APPROVALS_FIXTURES } from "../fixtures/approvals-view";
import { expectLook, expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";

const panel = (page: Page) => page.getByRole("tabpanel", { name: /^Approvals/ });
const open = (page: Page, approvals: string, params: Record<string, string> = {}, width = 480) =>
  openSidebar(page, { tab: "Approvals", width, params: { approvals, ...params } });
interface ApprovalHarness {
  __approvalRequests: { name: string; input: Record<string, unknown> }[];
  __setApprovalFault(kind: string, fault: string): void;
  orca: { plugin: { request(method: string, input: unknown): Promise<unknown> } };
}
const requests = (page: Page) => page.evaluate(() => {
  const host = window as unknown as ApprovalHarness;
  return host.__approvalRequests;
});
const workerCalls = async (page: Page, name: string) => (await requests(page)).filter((row) => row.name === `api.${name}`).map(({ input }) => input);
const approvalAria = (name: string) => readFileSync(`tests/ui/__snapshots__/approvals/${name}.aria.yml`, "utf8");

for (const [family, fixtures] of [["worker", APPROVALS_FIXTURES], ["design", APPROVALS_DESIGN_FIXTURES]] as const) {
  for (const [key, fixture] of Object.entries(fixtures)) for (const width of SIDEBAR_WIDTHS) {
    test(`${family}:${key} at ${width}px`, async ({ page }) => {
      await open(page, `${family}:${key}`, {}, width);
      const queue = panel(page);
      const original = "cards" in fixture ? fixture : APPROVALS_FIXTURES.factory;
      if (key === "noFocusedProject") {
        await expect(queue.getByText(/^No project is focused/)).toBeVisible();
        expect(await workerCalls(page, "approvals")).toEqual([]);
      } else {
        if (key === "filteredUI") await queue.getByRole("button", { name: "UI", exact: true }).click();
        const count = original.counts.waitingOnYou;
        await expect(queue.getByRole("heading", { name: original.counts.byFilter.all ? new RegExp(`^${count} waiting`) : "Nothing waiting on you" })).toBeVisible();
        await expect(queue.getByRole("article")).toHaveCount(original.cards.length);
        for (const card of original.cards) await expect(queue.getByRole("article", { name: card.title, exact: true })).toBeVisible();
        await expect(queue.getByText("shot 1", { exact: true })).toHaveCount(family === "design" ? 1 : 0);
        if (key === "summary") {
          const summary = await page.evaluate(() => {
            const host = window as unknown as ApprovalHarness;
            return host.orca.plugin.request("api.factorySummary", { projectId: "project" });
          });
          expect(summary).toMatchObject({
            intake: APPROVALS_FIXTURES.summary.intake,
            waitingOnYou: original.counts.waitingOnYou,
          });
        }
      }
      await expect(queue.getByText(/Decided by Jev|Retry on another model|Open factory|See all|Workstreams/i)).toHaveCount(0);
      await expectNoSideScroll(page);
      await expect(queue).toMatchAriaSnapshot(approvalAria(`${family}-${key}-${width}`));
      if (width === 480) {
        await page.setViewportSize({ width, height: 1500 });
        await expectLook(page, queue, ["approvals", `${family}-${key}.png`]);
      }
    });
  }
}

for (const width of SIDEBAR_WIDTHS) {
  test(`long title and actions wrap at ${width}px`, async ({ page }) => {
    await open(page, "design:sidebar", { open: "long" }, width);
    const queue = panel(page);
    await expect(queue.getByRole("article", { name: /Long approval title/ })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(queue).toMatchAriaSnapshot(approvalAria(`long-${width}`));
    if (width === 480) {
      await page.setViewportSize({ width, height: 1500 });
      await expectLook(page, queue, ["approvals", "long.png"]);
    }
  });
}

for (const width of SIDEBAR_WIDTHS) {
  test(`expanded Coming up at ${width}px`, async ({ page }) => {
    await open(page, "worker:factory", {}, width);
    const queue = panel(page);
    const toggle = queue.getByRole("button", { name: "Coming up", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const entry = queue.getByRole("listitem").filter({ hasText: "Rebrand Ensemble to Conductor" });
    await expect(entry.getByText("Release gate", { exact: true })).toHaveCount(1);
    await expect(entry.getByText("Reaches you after QA", { exact: true })).toBeVisible();
    await expect(entry.getByText("plan-build is at 4 of 11 tasks", { exact: true })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(queue).toMatchAriaSnapshot(approvalAria(`coming-up-${width}`));
    if (width === 480) {
      await page.setViewportSize({ width, height: 1500 });
      await expectLook(page, queue, ["approvals", "coming-up.png"]);
    }
  });
}

test("returning from an empty UI filter preserves worker order and count", async ({ page }) => {
  await open(page, "worker:filteredUI");
  const queue = panel(page);
  const titles = queue.getByRole("article").locator("strong").filter({ hasText: /#\d+/ });
  const order = APPROVALS_FIXTURES.factory.cards.map(({ title }) => title);
  await expect(titles).toHaveText(order);
  await queue.getByRole("button", { name: "UI", exact: true }).click();
  await expect(queue.getByText("No approvals match this filter.")).toBeVisible();
  await queue.getByRole("button", { name: "Show all", exact: true }).click();
  await expect(titles).toHaveText(order);
  await expect(queue.getByRole("heading", { name: /^2 waiting/ })).toBeVisible();
  await queue.getByRole("button", { name: "Coming up" }).click();
  await expect(queue.getByRole("button", { name: "Coming up" })).toHaveAttribute("aria-pressed", "true");
  await expect(queue.getByText("Reaches you after QA")).toBeVisible();
});

for (const [failure, count] of [["incomplete", 3], ["incomplete-empty", 0]] as const) {
  test(`${failure} never claims the queue is empty`, async ({ page }) => {
    await open(page, "worker:factory", { fail: failure });
    const queue = panel(page);
    await expect(queue.getByRole("heading", { name: "Waiting count unavailable" })).toBeVisible();
    await expect(queue.getByText("Some approvals could not be loaded")).toBeVisible();
    await expect(queue.getByRole("article")).toHaveCount(count);
    await expect(queue.getByText(/Nothing waiting|No approvals match/)).toHaveCount(0);
  });
}

test("the ordinary slice is capped at 50 without changing the total", async ({ page }) => {
  await open(page, "worker:factory", { open: "off-page" });
  await expect(panel(page).getByRole("article")).toHaveCount(50);
  await expect(panel(page).getByText("Showing the oldest 50 of 51 cards in this filter.")).toBeVisible();
});

test("a failed refresh retains the last same-scope cards", async ({ page }) => {
  await open(page, "worker:factory");
  await expect(panel(page).getByRole("article")).toHaveCount(3);
  await page.evaluate(() => {
    const host = window as unknown as ApprovalHarness;
    host.__setApprovalFault("list", "list-error");
  });
  await expect(panel(page).getByRole("alert")).toContainText("Showing the last loaded view");
  await expect(panel(page).getByRole("article")).toHaveCount(3);
});

const actionCases = [
  ["sidebar", "confirmBriefCard", "Confirm and start", "confirm-brief"],
  ["releaseShip", "approveCard", "I released it", "approve"],
  ["sidebar", "retryCard", "Retry", "retry"],
  ["decisionRoute", "answerDecision", "Answer no", "answer-no"],
  ["decisionRoute", "routeCard", "Pick a route", "route"],
] as const;
for (const [fixture, handler, label, action] of actionCases) {
  test(`${handler} sends the displayed selector and revision only`, async ({ page }) => {
    await open(page, `worker:${fixture}`);
    const card = APPROVALS_FIXTURES[fixture].cards.find(({ actions }) => actions.some(({ name }) => name === action))!;
    const article = panel(page).getByRole("article", { name: card.title, exact: true });
    const button = article.getByRole("button", { name: label, exact: true });
    let body = {};
    if (handler === "routeCard") {
      await expect(button).toBeDisabled();
      const { workstream, block, label } = card.route!.choices[1];
      await article.getByLabel("Route destination").selectOption({ label });
      body = { destination: { workstream, block } };
    }
    if (handler === "answerDecision") body = { answer: "no" };
    await button.click();
    await expect(article).toHaveCount(0);
    expect(await workerCalls(page, handler)).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, ...body }]);
  });
}

test("Send back requires a note; committed loss refreshes before Undo", async ({ page }) => {
  await open(page, "worker:factory", { fail: "lost" });
  const card = APPROVALS_FIXTURES.factory.cards.find(({ kind }) => kind === "plan-gate")!;
  const article = panel(page).getByRole("article", { name: card.title, exact: true });
  await article.getByRole("button", { name: "Send back" }).click();
  const note = article.getByRole("textbox", { name: "Send back note" });
  await note.fill("   ");
  await expect(article.getByRole("button", { name: "Send back" }).last()).toBeDisabled();
  await note.fill("  Add a rollback step.  ");
  await article.getByRole("button", { name: "Send back" }).last().click();
  await expect(panel(page).getByRole("alert")).toContainText("The outcome is unknown");
  await expect(article).toHaveCount(0);
  expect(await workerCalls(page, "sendBackCard")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, note: "Add a rollback step." }]);
  await page.evaluate(() => {
    const host = window as unknown as ApprovalHarness;
    host.__setApprovalFault("action", "none");
  });
  await panel(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel(page).getByText("Undone. The card is back in the queue.")).toBeVisible();
  await expect(article).toBeVisible();
  expect(await workerCalls(page, "undoLast")).toEqual([{ projectId: "project", actionId: "action-1" }]);
});

test("brief confirmation separates save, notification and start", async ({ page }) => {
  await open(page, "worker:sidebar", { fail: "brief-partial" });
  await panel(page).getByRole("button", { name: "Confirm and start" }).click();
  await expect(panel(page).getByText("Brief saved. Lead not notified. Run not started.")).toBeVisible();
});

for (const width of SIDEBAR_WIDTHS) {
  test(`Take over confirms in the card and preserves the journaled checkout at ${width}px`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => Object.assign(window, { __copiedPath: value }),
      } });
    });
    await open(page, "worker:sidebar", { fail: "cleanup-partial", open: "editor-refused" }, width);
    const card = APPROVALS_FIXTURES.sidebar.cards.find(({ kind }) => kind === "escalation")!;
    const article = panel(page).getByRole("article", { name: card.title, exact: true });
    const takeOver = article.getByRole("button", { name: "Take over", exact: true }).first();
    const confirmation = article.getByRole("group", { name: /^Take over .*leave the worktree/ });
    await takeOver.click();
    await expect(confirmation).toBeVisible();
    await expectNoSideScroll(page);
    await expect(confirmation).toMatchAriaSnapshot(approvalAria(`take-over-confirm-${width}`));
    if (width === 480) await expectLook(page, confirmation, ["approvals", "take-over-confirm.png"]);
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    expect(await workerCalls(page, "takeOverCard")).toEqual([]);
    await takeOver.click();
    await confirmation.getByRole("button", { name: "Take over", exact: true }).click();

    const queue = panel(page);
    const edit = queue.getByRole("button", { name: "Open in editor" });
    const copy = queue.getByRole("button", { name: "Copy path" });
    await expect(queue.getByText(/Cleanup did not finish/)).toBeVisible();
    await expect(edit).toHaveCount(1);
    await expect(copy).toHaveCount(1);
    expect(await workerCalls(page, "takeOverCard")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision }]);

    await page.getByRole("tab", { name: "Runs", exact: true }).click();
    await page.getByRole("tab", { name: /^Approvals/ }).click();
    const path = queue.getByText(card.worktreePath!, { exact: true });
    await expect(path).toBeVisible();
    await expect(queue.getByText(/Cleanup did not finish/)).toHaveCount(0);
    await expect(edit).toHaveCount(1);
    await expect(copy).toHaveCount(1);
    const notice = queue.getByRole("status").filter({ has: page.getByText(card.worktreePath!, { exact: true }) });
    await expectNoSideScroll(page);
    await expect(notice).toMatchAriaSnapshot(approvalAria(`take-over-journal-${width}`));
    if (width === 480) await expectLook(page, notice, ["approvals", "take-over-journal.png"]);
    await copy.click();
    await expect(queue.getByText("Path copied.")).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { __copiedPath?: string }).__copiedPath)).toBe(card.worktreePath);
    await edit.click();
    await expect(queue.getByText(/Could not open the worktree/)).toBeVisible();
    expect(await workerCalls(page, "openWorktree")).toEqual([{ workspaceId: "take-over-workspace", path: card.worktreePath }]);
  });
}

for (const failure of ["stale", "gone", "note-required", "unsupported", "not-owner", "final", "grant-failed", "host-failed", "failed"]) {
  test(`${failure} refusal keeps the card and refreshes`, async ({ page }) => {
    await open(page, "worker:releaseShip", { fail: failure });
    await panel(page).getByRole("button", { name: "I released it" }).click();
    await expect(panel(page).getByRole("alert")).not.toContainText("outcome is unknown");
    await expect(panel(page).getByRole("article")).toHaveCount(1);
    await expect.poll(async () => (await workerCalls(page, "approvals")).filter(({ limit }) => limit !== 1).length).toBeGreaterThan(1);
  });
}

test("Open verifies scope and uses only the returned run id", async ({ page }) => {
  await open(page, "worker:sidebar", { open: "report-refused" });
  const card = APPROVALS_FIXTURES.sidebar.cards.find(({ kind }) => kind === "escalation")!;
  await panel(page).getByRole("article", { name: card.title, exact: true }).getByRole("button", { name: "Open", exact: true }).click();
  await expect(panel(page).getByRole("alert")).toContainText("Could not open the run report");
  expect(await workerCalls(page, "openApprovalLink")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, kind: "run" }]);
  expect(await workerCalls(page, "openReport")).toEqual([{ runId: card.run!.id }]);
});

test("an All-projects action and its Undo use only the global selector", async ({ page }) => {
  await open(page, "worker:releaseShip", { open: "alternate-project" });
  await expect(panel(page).getByRole("article")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(panel(page).getByRole("article")).toHaveCount(2);
  const alternate = APPROVALS_FIXTURES.decisionRoute.cards[0];
  const other = panel(page).getByRole("article", { name: alternate.title, exact: true });
  await other.getByRole("button", { name: "Answer no", exact: true }).click();
  await expect(other).toHaveCount(0);
  expect(await workerCalls(page, "answerDecision")).toEqual([{
    allProjects: true, cardId: "alternate-project-card", revision: alternate.revision, answer: "no",
  }]);
  const release = APPROVALS_FIXTURES.releaseShip.cards[0];
  const card = panel(page).getByRole("article", { name: release.title, exact: true });
  await card.getByRole("button", { name: "I released it", exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(await workerCalls(page, "approveCard")).toEqual([{
    allProjects: true, cardId: release.id, revision: release.revision,
  }]);
  await expect(panel(page).getByText("You can undo this until the next block starts.")).toBeVisible();
  await panel(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card).toHaveCount(1);
  expect(await workerCalls(page, "undoLast")).toEqual([{ allProjects: true, actionId: "action-2" }]);
});

test("focus movement discards an unsent note and a former project's Undo", async ({ page }) => {
  await open(page, "worker:releaseShip", { open: "alternate-project" });
  const card = panel(page).getByRole("article", { name: APPROVALS_FIXTURES.releaseShip.cards[0].title, exact: true });
  await card.getByRole("button", { name: "Send back", exact: true }).click();
  await card.getByRole("textbox", { name: "Send back note" }).fill("Do not send this.");
  await setFocus(page, "other");
  await expect(card).toHaveCount(0);
  await expect(panel(page).getByRole("textbox", { name: "Send back note" })).toHaveCount(0);
  await setFocus(page, "main");
  await expect(card.getByRole("textbox", { name: "Send back note" })).toHaveCount(0);
  expect(await workerCalls(page, "sendBackCard")).toEqual([]);
  await card.getByRole("button", { name: "I released it", exact: true }).click();
  const undo = panel(page).getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  await setFocus(page, "other");
  await expect(undo).toHaveCount(0);
  expect(await workerCalls(page, "undoLast")).toEqual([]);
});

for (const fault of ["badge-error", "badge-incomplete", "badge-wrong-scope"]) {
  test(`${fault} hides the badge on Runs until a complete read`, async ({ page }) => {
    await openSidebar(page, { params: { approvals: "worker:factory" } });
    const badge = page.getByRole("tab", { name: /^Approvals/ });
    await expect(badge).toHaveAccessibleName("Approvals 2");
    const setFault = (value: string) => page.evaluate((value) => {
      const host = window as unknown as ApprovalHarness;
      host.__setApprovalFault("badge", value);
    }, value);
    await setFault(fault);
    await expect(badge).toHaveAccessibleName("Approvals");
    await setFault("");
    await expect(badge).toHaveAccessibleName("Approvals 2");
  });
}

test("a command continuation retains the worker label", async ({ page }) => {
  await open(page, "worker:genericGate", { open: "command" });
  await expect(panel(page).getByText("Continues to the command at Development › Publish")).toBeVisible();
});
