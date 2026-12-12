import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, setFocus, SIDEBAR_NOW, SIDEBAR_WIDTHS } from "./harness";

interface FakeWorker {
  __approvalWorker(): { workerId: string; requestIds: string[] };
  __requestApproval(options?: { expiresIn: number; target: string }): string;
  __holdApprovalChanges(hold: boolean): void;
  __holdGrantReads(): void;
  __releaseGrantReads(): void;
  __holdApprovalReads(kind: string, id: string): void;
  __releaseApprovalReads(): void;
  __setApprovalFault(kind: string, fault: string): void;
  __hintApproval(card: string): number;
  __consumedApprovalHints: number[];
  __setApprovalHintProject(focused: boolean): void;
  __refreshApprovalHints(): void;
  __approvalRequests: { name: string; input: Record<string, unknown> }[];
}
const grants = (page: Page) => page.getByRole("region", { name: "Terminal approval request" });
const badge = (page: Page) => page.getByRole("button", { name: "Terminal request", exact: true });
const worker = (page: Page) => page.evaluate(() => {
  const host = window as unknown as FakeWorker;
  return host.__approvalWorker();
});
const recorded = (page: Page) => page.evaluate(() => {
  const host = window as unknown as FakeWorker;
  return host.__approvalRequests;
});

test("same-worker Session to Approvals cutover preserves request identity", async ({ page }) => {
  await openSidebar(page, { width: 400, params: { grantCutover: "1", grant: "open" }, waitUntilReady: false });
  await expect(page.getByRole("region", { name: "Session", exact: true }).getByRole("button", { name: "Deny" })).toBeVisible();
  const before = await worker(page);
  expect(before.requestIds).toHaveLength(1);
  await page.getByRole("button", { name: "Mount Sidebar" }).click();
  await expect(page.getByRole("region", { name: "Session", exact: true })).toHaveCount(0);
  await expect(grants(page)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
  await expect(badge(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeInViewport({ ratio: 1 });
  await expectNoSideScroll(page);
  await badge(page).click();
  await expect(grants(page)).toHaveCount(1);
  expect(await worker(page)).toEqual(before);
  await grants(page).getByRole("button", { name: "Deny" }).click();
  await expect(grants(page)).toHaveCount(0);
  await expect(badge(page)).toHaveCount(0);
  expect((await recorded(page)).filter(({ name }) => name === "api.denyGrantRequest")).toEqual([
    { name: "api.denyGrantRequest", input: { requestId: before.requestIds[0] } },
  ]);
  await expectNoSideScroll(page);
});

test("ordinary panel reload replaces the worker and starts without the old request", async ({ page }) => {
  await openSidebar(page);
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__requestApproval();
  });
  await badge(page).click();
  await expect(grants(page)).toHaveCount(1);
  const before = await worker(page);
  await page.reload();
  await expect(page.getByRole("region", { name: "This workspace" })).toBeVisible();
  const after = await worker(page);
  expect(after.workerId).not.toBe(before.workerId);
  expect(after.requestIds).toEqual([]);
  await expect(badge(page)).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__requestApproval({ target: "Fresh request after reload", expiresIn: 120_000 });
  });
  await badge(page).click();
  await expect(grants(page).getByText(/Fresh request after reload/)).toBeVisible();
  expect((await worker(page)).requestIds[0]).not.toBe(before.requestIds[0]);
});

test("client removes requests on staggered deadlines despite held worker reads", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (/482\s?91[34]/.test(`${key}:${value}`)) throw new Error("Approval challenge in storage");
      return original.call(this, key, value);
    };
  });
  await page.clock.install({ time: SIDEBAR_NOW });
  await openSidebar(page, { clock: null, params: { grant: "two" } });
  await badge(page).click();
  await expect(grants(page)).toHaveCount(2);
  const first = grants(page).filter({ hasText: "Dark mode toggle" });
  const second = grants(page).filter({ hasText: "Support" });
  await expect(first.getByText(/^Expires in 30 seconds$/)).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__holdApprovalChanges(true);
    host.__holdGrantReads();
  });
  const reads = (await recorded(page)).filter(({ name }) => name === "api.pendingGrants").length;
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(async () => (await recorded(page)).filter(({ name }) => name === "api.pendingGrants").length).toBeGreaterThan(reads);
  await page.clock.runFor(5000);
  await expect(first.getByText(/^Expires in (24|25) seconds$/)).toBeVisible();
  const leak = await page.evaluate(() => ({
    url: location.href,
    attributes: [...document.querySelectorAll("*")].flatMap((element) => [...element.attributes].map(({ value }) => value)).join(" "),
    storage: JSON.stringify({ ...localStorage, ...sessionStorage }),
  }));
  expect(JSON.stringify(leak)).not.toMatch(/482\s?91[34]/);
  await page.clock.runFor(26_000);
  await expect(first).toHaveCount(0);
  await expect(second.getByText(/^Expires in (38|39) seconds$/)).toBeVisible();
  await expect(badge(page)).toBeVisible();
  await page.clock.runFor(40_000);
  await expect(grants(page)).toHaveCount(0);
  await expect(badge(page)).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__releaseGrantReads();
  });
  await page.clock.runFor(1000);
  await expect(grants(page)).toHaveCount(0);
  await expect(badge(page)).toHaveCount(0);
  expect(logs.join("\n")).not.toMatch(/482\s?91[34]/);
});

const denyCalls = async (page: Page) => (await recorded(page)).filter(({ name }) => name === "api.denyGrantRequest").map(({ input }) => input);
const approvalsPanel = (page: Page) => page.getByRole("tabpanel", { name: /^Approvals/ });
const grantRefs = async (page: Page, state: string, width: number) => {
  const panel = approvalsPanel(page);
  await expectNoSideScroll(page);
  await expect(panel).toMatchAriaSnapshot(readFileSync(`tests/ui/__snapshots__/approvals/grant-${state}-${width}.aria.yml`, "utf8"));
  if (width === 480) await expectLook(page, panel, ["approvals", `grant-${state}.png`]);
};

for (const width of SIDEBAR_WIDTHS) {
  for (const grant of ["open", "two", "long", "expired"] as const) {
    test(`Terminal grant ${grant} at ${width}px`, async ({ page }) => {
      await openSidebar(page, { width, params: { grant } });
      if (grant === "expired") {
        await expect.poll(async () => (await recorded(page)).some(({ name }) => name === "api.pendingGrants")).toBe(true);
        await expect(badge(page)).toHaveCount(0);
        await page.getByRole("tab", { name: /^Approvals/ }).click();
        await expect(grants(page)).toHaveCount(0);
      } else {
        await expect(badge(page)).toBeInViewport({ ratio: 1 });
        await badge(page).click();
        await expect(grants(page)).toHaveCount(grant === "two" ? 2 : 1);
      }
      await expect(approvalsPanel(page).getByRole("heading", { name: "Nothing waiting on you" })).toBeVisible();
      await grantRefs(page, grant, width);
      if (grant === "two") {
        const { requestIds: [first, second] } = await worker(page);
        await grants(page).filter({ hasText: "Dark mode toggle" }).getByRole("button", { name: "Deny" }).click();
        await expect(grants(page)).toHaveCount(1);
        await expect(grants(page).getByText(/Support/)).toBeVisible();
        expect((await worker(page)).requestIds).toEqual([second]);
        expect(await denyCalls(page)).toEqual([{ requestId: first }]);
        await expect(badge(page)).toBeVisible();
      }
    });
  }

  for (const fail of ["deny-refused", "deny-lost", "grant-read-error"] as const) {
    test(`Terminal grant ${fail} at ${width}px`, async ({ page }) => {
      await openSidebar(page, { width, params: { grant: "open", fail } });
      if (fail === "grant-read-error") {
        await expect.poll(async () => (await recorded(page)).some(({ name }) => name === "api.pendingGrants")).toBe(true);
        expect((await worker(page)).requestIds).toHaveLength(1);
        await expect(badge(page)).toHaveCount(0);
        await page.getByRole("tab", { name: /^Approvals/ }).click();
        await expect(grants(page)).toHaveCount(0);
        await expect(approvalsPanel(page).getByRole("heading", { name: "Nothing waiting on you" })).toBeVisible();
        await grantRefs(page, fail, width);
        await page.evaluate(() => (window as unknown as FakeWorker).__setApprovalFault("grant-read", "none"));
        await expect(grants(page)).toHaveCount(1);
        return;
      }

      await badge(page).click();
      const requestId = (await worker(page)).requestIds[0];
      if (fail === "deny-lost") await page.evaluate(() => (window as unknown as FakeWorker).__holdGrantReads());
      await grants(page).getByRole("button", { name: "Deny" }).click();
      await expect(grants(page).getByRole("alert")).toContainText(fail === "deny-refused" ? "This request expired." : "The outcome is unknown");
      await expect(approvalsPanel(page).getByRole("heading", { name: "Nothing waiting on you" })).toBeVisible();
      expect(await denyCalls(page)).toEqual([{ requestId }]);
      await grantRefs(page, fail, width);
      if (fail === "deny-lost") {
        await page.evaluate(() => (window as unknown as FakeWorker).__releaseGrantReads());
        await expect(grants(page)).toHaveCount(0);
        await expect(badge(page)).toHaveCount(0);
      } else {
        expect((await worker(page)).requestIds).toEqual([requestId]);
        await expect(badge(page)).toBeVisible();
      }
    });
  }
}

for (const state of ["pending", "refused"]) {
  test(`the grant can be denied while initial sidebar state is ${state}`, async ({ page }) => {
    await page.addInitScript((state) => {
      type Orca = { plugin: { request(name: string, input: unknown): Promise<unknown> } };
      let shim: Orca;
      Object.defineProperty(window, "orca", {
        get: () => shim,
        set: (api: Orca) => { shim = { ...api, plugin: { ...api.plugin, request: (name, input) =>
          name !== "api.state" ? api.plugin.request(name, input)
            : state === "pending" ? new Promise(() => {}) : Promise.reject(new Error("State refused")),
        } }; },
      });
    }, state);
    await openSidebar(page, { width: 400, params: { grant: "open" } });
    if (state === "refused") await expect(page.getByText(/State refused/)).toBeVisible();
    await badge(page).click();
    await expect(grants(page)).toHaveCount(1);
    const requestId = (await worker(page)).requestIds[0];
    await grants(page).getByRole("button", { name: "Deny" }).click();
    await expect(grants(page)).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
    expect(await denyCalls(page)).toEqual([{ requestId }]);
  });
}

test("a terminal request opens Approvals without discarding the preset draft", async ({ page }) => {
  await openSidebar(page, { tab: "Teams", width: 400 });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const name = page.locator("input.te-name");
  await name.fill("Unsaved preset name");
  await page.evaluate(() => (window as unknown as FakeWorker).__requestApproval());
  await badge(page).click();
  await expect(name).toBeHidden();
  await expect(grants(page)).toHaveCount(1);
  await grants(page).getByRole("button", { name: "Deny" }).click();
  await expect(badge(page)).toHaveCount(0);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Teams", exact: true }).click();
  await expect(name).toBeVisible();
  await expect(name).toHaveValue("Unsaved preset name");
});

test("scope preference survives reload on Runs and History", async ({ page }) => {
  await openSidebar(page, { scenario: "shell-stubs" });
  const scope = page.getByRole("checkbox", { name: "All projects" });
  await scope.check();
  await expect(scope).toBeEnabled();
  await page.reload();
  await expect(scope).toBeChecked();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(scope).toBeChecked();
});

test("pinned Runs picker rejects a stale workspace selection", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-multi-lead" });
  const pin = page.getByRole("region", { name: "This workspace" });
  const picker = pin.getByRole("combobox");
  await picker.selectOption("sidebar-second");
  await expect(picker).toHaveValue("sidebar-second");
  await setFocus(page, "feature");
  await expect(pin.getByText("No team run in this workspace.")).toBeVisible();
  await setFocus(page, "main");
  await expect(picker).toHaveValue("sidebar-lead");
});

const openHints = (page: Page) => openSidebar(page, { params: {
  approvals: "worker:factory", approvalHintDriver: "1", open: "off-page",
}, waitUntilReady: false });
const hint = (page: Page, card: string) => page.evaluate((id) => {
  const host = window as unknown as FakeWorker;
  return host.__hintApproval(id);
}, card);
const consumed = (page: Page) => page.evaluate(() => {
  const host = window as unknown as FakeWorker;
  return host.__consumedApprovalHints;
});

test("compact navigation resets the filter and never invokes an owner action", async ({ page }) => {
  await openHints(page);
  await page.getByRole("button", { name: "Escalations", exact: true }).click();
  await page.getByRole("button", { name: /Release candidate 1\b/ }).click();
  await expect(page.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("article", { name: "Release candidate 1", exact: true })).toBeFocused();
  expect((await recorded(page)).map(({ name }) => name).every((name) => name === "api.approvals")).toBe(true);
});

test("a delayed target cannot supersede a newer hint; repeated navigation gets new IDs", async ({ page }) => {
  await openHints(page);
  const last = page.getByRole("article", { name: "Release candidate 51", exact: true });
  await expect(page.getByRole("article")).toHaveCount(50);
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__holdApprovalReads("lookup", "page-card-51");
  });
  const a = await hint(page, "page-card-51");
  await expect.poll(async () => (await recorded(page)).some(({ input }) => input.cardId === "page-card-51")).toBe(true);
  const b = await hint(page, "page-card-1");
  await expect(page.getByRole("article", { name: "Release candidate 1", exact: true })).toBeFocused();
  await page.evaluate(() => {
    const host = window as unknown as FakeWorker;
    host.__releaseApprovalReads();
  });
  await expect(last).toHaveCount(0);
  expect(await consumed(page)).toEqual([b]);
  const c = await hint(page, "page-card-51");
  await expect(last).toBeFocused();
  await expect.poll(() => consumed(page)).toEqual([b, c]);
  expect(c).not.toBe(a);
  expect((await recorded(page)).some(({ input }) => input.cardId === "page-card-51" && input.projectId === "project" && input.filter === "all")).toBe(true);
  await page.getByRole("button", { name: "Escalations", exact: true }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(last).toHaveCount(0);
  const d = await hint(page, "page-card-51");
  await expect(last).toBeFocused();
  await expect.poll(() => consumed(page)).toEqual([b, c, d]);
});

test("a no-project hint is consumed once and does not replay after scope is restored", async ({ page }) => {
  await openHints(page);
  await expect(page.getByRole("article")).toHaveCount(50);
  await page.evaluate(() => (window as unknown as FakeWorker).__setApprovalHintProject(false));
  await expect(page.getByText(/^No project is focused/)).toBeVisible();
  const before = await recorded(page);
  const id = await hint(page, "page-card-51");
  await expect(page.getByText("Could not find that approval in the selected projects.")).toBeVisible();
  await expect.poll(() => consumed(page)).toEqual([id]);
  expect(await recorded(page)).toEqual(before);
  await page.evaluate(() => (window as unknown as FakeWorker).__setApprovalHintProject(true));
  await expect(page.getByRole("article")).toHaveCount(50);
  expect((await recorded(page)).filter(({ input }) => input.cardId)).toEqual([]);
  expect(await consumed(page)).toEqual([id]);
});

test("an off-page lookup survives successive same-scope queue refreshes", async ({ page }) => {
  await openHints(page);
  await expect(page.getByRole("article")).toHaveCount(50);
  await page.evaluate(() => (window as unknown as FakeWorker).__holdApprovalReads("lookup", "page-card-51"));
  const lookups = async () => (await recorded(page)).filter(({ input }) => input.cardId).map(({ input }) => input);
  const id = await hint(page, "page-card-51");
  await expect.poll(lookups).toEqual([{ projectId: "project", filter: "all", cardId: "page-card-51" }]);
  const reads = async () => (await recorded(page)).filter(({ name, input }) => name === "api.approvals" && !input.cardId && input.limit !== 1).length;
  for (let i = 0; i < 3; i++) {
    const before = await reads();
    await page.evaluate(() => (window as unknown as FakeWorker).__refreshApprovalHints());
    await expect.poll(reads).toBeGreaterThan(before);
  }
  expect(await lookups()).toHaveLength(1);
  await page.evaluate(() => (window as unknown as FakeWorker).__releaseApprovalReads());
  await expect(page.getByRole("article", { name: "Release candidate 51", exact: true })).toBeFocused();
  await expect.poll(() => consumed(page)).toEqual([id]);
});

test("the handoff and disabled policies never dispatch an owner request", async ({ page }) => {
  await openSidebar(page, { params: {
    approvals: "worker:sidebar", approvalHintDriver: "1", approvalPolicy: "1",
  }, waitUntilReady: false });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Handed off to Approvals");
  await expect(page.getByRole("button", { name: "Take over", exact: true })).toBeDisabled();
  await expect(page.getByText("Unavailable in this example")).toBeVisible();
  expect((await recorded(page)).map(({ name }) => name)).toEqual(["api.approvals"]);
});

for (const fault of ["missing", "lookup-error", "lookup-wrong-scope"]) {
  test(`${fault} hint leaves the ordinary queue in place`, async ({ page }) => {
    await openHints(page);
    await expect(page.getByRole("article")).toHaveCount(50);
    if (fault !== "missing") await page.evaluate((fault) => {
      const host = window as unknown as FakeWorker;
      host.__setApprovalFault("lookup", fault);
    }, fault);
    const id = await hint(page, fault === "missing" ? "missing-card" : "page-card-51");
    await expect(page.getByText("Could not find that approval in the selected projects.")).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(50);
    await expect.poll(() => consumed(page)).toEqual([id]);
  });
}
