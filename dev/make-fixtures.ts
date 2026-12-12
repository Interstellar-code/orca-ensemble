// Builds dev/fixtures.js for the static run-report harness from synthetic team and delegation runs.
// To include real Conductor runs, explicitly run: node dev/.make-fixtures.mjs --real-runs
// This bundles local run content into the output; do not share or check it in.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addBatch, addPost, addTasks, attachPacket, claimPaths, claimTask, completeTask, createRun, finishMember, markCollected, markInbox, markPlansNotified, markVerdictsDelivered, normalizeRun, rejectTask, reviewPlan,
  startBatch, startRound, submitPlan, summarizeBatch, taskOf, updateMember, updateTasks, upsertMember, type Brief, type Run,
} from "../src/shared/collab";
import { logEvents, traceRun, type FlowParty, type NewEvent } from "../src/shared/flow";
import { conductorStateRoot, validateStateFile, validateStorePaths } from "../src/shared/paths";
import { emptySignals, type PlanSignals } from "../src/shared/plan-signals";
import type { ApprovalView, GrantRequestView, PendingBriefView, RunDetail, RunFactory, RunListEntry } from "../src/shared/views";
import { APPROVALS_DESIGN_FIXTURES, APPROVALS_FIXTURE_AT, APPROVALS_FIXTURES } from "../tests/fixtures/approvals-view";

const T0 = Date.parse("2026-11-16T09:00:00.000Z");
let clock = 0;
const at = () => new Date(T0 + clock * 1000).toISOString();

/** Applies a change the way the run store does: trace, then log. */
function step(run: Run, change: (run: Run, now: string) => Run, actor: FlowParty = "plugin", seconds = 20): Run {
  clock += seconds;
  const now = at();
  const after = change(run, now);
  return after === run ? run : logEvents(after, traceRun(run, after, actor), now);
}
/** Notices the plugin logs itself once sent. */
function note(run: Run, events: NewEvent[], seconds = 2): Run {
  clock += seconds;
  return logEvents(run, events, at());
}
const ok = <T extends { run: Run; error?: string; errors?: string[] }>(result: T): Run => {
  if (result.error || result.errors?.length) throw new Error(result.error ?? result.errors!.join("; "));
  return result.run;
};

type Extra = { agent: string | null; model: string | null; live: string | null };

function detailOf(run: Run, extra: (agentId: string) => Extra): RunDetail {
  const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
  return {
    id: run.id, mode: run.mode, title: run.title, reason: run.reason, status: run.status, round: run.round, rounds: run.rounds, planApproval: run.planApproval, createdAt: run.createdAt, updatedAt: run.updatedAt,
    itemId: run.itemId ?? null,
    archived: false, leadAgentId: run.leadAgentId,
    endedAt: run.endedAt, endReason: run.endReason, outcome: run.outcome, outcomeBy: run.outcomeBy,
    derivedOutcome: run.derivedOutcome, outcomeNote: run.outcomeNote,
    brief: run.brief,
    plan: run.plan ?? null,
    signals: run.signals ?? null,
    leadReadSeq: run.leadReadSeq,
    // Runs captured before members were named after their roles carry a `#XXXX` suffix.
    members: run.members.map((member) => ({ role: member.role, agentId: member.agentId, title: member.title.replace(/#[0-9A-F]{3,4}$/i, ""), state: member.state, task: clip(member.task, 6000), result: member.result, collected: member.collected, readSeq: member.readSeq, inboxSeq: member.inboxSeq, retired: member.retired, dispatchedAt: member.dispatchedAt, ...extra(member.agentId) })),
    tasks: run.tasks.map((task) => ({ id: task.id, title: task.title, detail: task.detail, role: task.role, deps: task.deps, waitingOn: task.state === "todo" ? task.deps.filter((dep) => taskOf(run, dep)?.state !== "done") : [], files: task.files, state: task.state, owner: task.owner, ownerTitle: task.ownerTitle, result: task.result, plan: task.plan ? { text: task.plan.text, status: task.plan.status, feedback: task.plan.feedback, delivered: task.plan.delivered } : null, feedback: task.feedback, createdBy: task.createdBy, updatedAt: task.updatedAt })),
    posts: run.posts.slice(-300).map((post) => ({ ...post, text: clip(post.text, 6000) })),
    claims: run.claims.map((claim) => ({ ...claim, path: claim.path || "." })),
    events: run.events,
    batches: run.batches.map((batch) => ({ ...batch })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// A team run: intake brief, a task board with dependencies, plan approval (one plan sent back), board posts, file claims,
// a review that sends a task back, a dropped task and a second round.

function teamRun(): { run: Run; extra: Record<string, Extra> } {
  clock = 0;
  const brief: Brief = {
    title: "Dark mode for the settings page",
    goal: "Users can switch the app between light, dark and system themes from Settings, and the choice sticks across reloads.",
    requirements: ["A theme setting (light, dark, system) stored with the user's preferences", "A toggle in Settings → Appearance", "Every screen reads colors from CSS variables, so the theme applies everywhere", "\"System\" follows prefers-color-scheme live"],
    acceptance: ["Switching the theme recolors the app without a reload", "The choice survives a reload and a new login", "No flash of the light theme on load when dark is chosen", "Text contrast meets WCAG AA in both themes"],
    constraints: ["Keep the light theme as the default", "No new runtime dependencies"],
    outOfScope: ["Per-workspace themes", "A theme editor"],
    userConfirmation: "Looks good, go ahead. Keep light as the default for now.",
  };
  let run = createRun({ id: "RTEAMDEMO1", leadAgentId: "term_lead", workspaceId: "w", mode: "team", title: brief.title, reason: "Several roles touch shared files (API, UI, styles); they need a shared board and review.", rounds: 2, brief, planApproval: true, now: at() });
  run = logEvents(run, traceRun(null, run, "lead"), at());
  const members = [
    { role: "api", agentId: "term_api", title: "api" },
    { role: "ui", agentId: "term_ui_old", title: "ui" },
    { role: "tester", agentId: "term_test", title: "tester" },
  ];
  for (const member of members) run = step(run, (current, now) => upsertMember(current, { ...member, task: "" }, now), "lead", 4);
  run = step(run, (current, now) => addPost(current, { author: "lead", agentId: "term_lead", kind: "brief", text: `${brief.title}\n\n${brief.goal}\n\nAcceptance:\n- ${brief.acceptance.join("\n- ")}`, to: ["all"], files: [] }, now).run, "lead", 3);
  run = step(run, (current, now) => ok(addTasks(current, [
    { title: "Add a theme setting to the user preferences API", detail: "Extend PATCH /api/preferences with `theme: \"light\" | \"dark\" | \"system\"`, validate it, default to light.", role: "api", files: ["src/api/preferences.ts", "src/api/schema.ts"] },
    { title: "Theme toggle in Settings → Appearance", detail: "A segmented control with Light, Dark and System. Saves through the preferences API and applies at once.", role: "ui", after: ["1"], files: ["src/ui/settings/ThemeToggle.tsx"] },
    { title: "Move every color to CSS variables and add the dark palette", detail: "Replace hard-coded colors with tokens from tokens.ts; add a dark palette under html.dark.", role: "ui", files: ["src/ui/theme.css", "src/ui/tokens.ts"] },
    { title: "Restore the theme before first paint", detail: "Read the saved theme in the inline boot script so dark users never see a light flash.", role: "api", after: ["1"], files: ["src/boot.ts"] },
    { title: "End-to-end test for switching and persisting the theme", detail: "Playwright: switch to dark, reload, log out and in, check the html class and a sampled color.", role: "tester", after: ["2", "3"] },
    { title: "Write the docs page for themes", role: null },
  ], "lead", now)), "lead", 30);

  // api takes T1, plans it, the lead approves, it finishes.
  run = step(run, (current, now) => ok(claimTask(current, "term_api", "T1", now)), "term_api", 40);
  run = step(run, (current, now) => ok(submitPlan(current, "term_api", "T1", "1. Add `theme` to the Preferences schema with a default of \"light\".\n2. Validate it in the PATCH handler and return 400 on other values.\n3. Migration: existing rows get null and read as light.\n4. Unit tests for the handler.", now)), "term_api", 60);
  run = step(run, (current, now) => markPlansNotified(current, ["T1"], true, now), "plugin", 3);
  run = note(run, [{ component: "plans", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: "T1", note: "" }]);
  // ui takes T3 at the same time.
  run = step(run, (current, now) => ok(claimTask(current, "term_ui_old", "T3", now)), "term_ui_old", 10);
  run = step(run, (current, now) => ok(reviewPlan(current, "T1", true, "Good. Keep the default in one place.", now)), "lead", 50);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T1"], true, now), "plugin", 3);
  run = note(run, [{ component: "plans", action: "verdict", direction: "out", from: "plugin", to: ["term_api"], subject: "T1", note: "" }]);
  run = step(run, (current, now) => ok(submitPlan(current, "term_ui_old", "T3", "Add new tokens --surface-dark-1..4 and swap colors per component.", now)), "term_ui_old", 30);
  run = note(run, [{ component: "plans", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: "T3", note: "" }]);
  run = step(run, (current, now) => ok(addPost(current, { author: "api", agentId: "term_api", kind: "update", text: "PATCH /api/preferences now accepts theme: light | dark | system. GET returns \"light\" when unset.", to: ["ui"], files: ["src/api/preferences.ts"] }, now)), "term_api", 40);
  run = step(run, (current, now) => markInbox(current, "term_ui_old", current.posts.at(-1)!.seq, now), "plugin", 2);
  run = step(run, (current, now) => ok(reviewPlan(current, "T3", false, "Use the existing token names in tokens.ts instead of new ones, and define the dark values under html.dark.", now)), "lead", 45);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T3"], true, now), "plugin", 3);
  run = note(run, [{ component: "plans", action: "verdict", direction: "out", from: "plugin", to: ["term_ui_old"], subject: "T3", note: "" }]);
  run = step(run, (current, now) => ok(completeTask(current, "term_api", "T1", "Added `theme` to the preferences schema (default light) and validation in the PATCH handler; 6 unit tests pass (npm test -- preferences).", now)), "term_api", 70);
  run = step(run, (current, now) => ok(addPost(current, { author: "ui", agentId: "term_ui_old", kind: "question", text: "Should \"system\" follow prefers-color-scheme live, or only on load?", to: ["lead"], files: [] }, now)), "term_ui_old", 25);
  run = step(run, (current, now) => markInbox(current, "lead", current.posts.at(-1)!.seq, now), "plugin", 2);
  run = step(run, (current, now) => ({ ...current, leadReadSeq: current.posts.at(-1)!.seq }), "lead", 20);
  run = step(run, (current, now) => ok(addPost(current, { author: "lead", agentId: "term_lead", kind: "answer", text: "Live: listen to matchMedia changes while the theme is \"system\".", to: ["ui"], files: [] }, now)), "lead", 15);
  run = step(run, (current, now) => ok(submitPlan(current, "term_ui_old", "T3", "1. Map every hard-coded color to the existing tokens in tokens.ts.\n2. Add the dark values under html.dark in theme.css.\n3. Check contrast with the axe audit in both themes.", now)), "term_ui_old", 40);
  run = step(run, (current, now) => ok(reviewPlan(current, "T3", true, "", now)), "lead", 30);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T3"], true, now), "plugin", 3);
  // The ui role moves to another model: its member is replaced.
  run = step(run, (current, now) => ({ ...current, updatedAt: now, members: current.members.map((member) => (member.agentId === "term_ui_old" ? { ...member, retired: true, state: "done" as const } : member)), tasks: current.tasks.map((task) => (task.owner === "term_ui_old" && task.state === "doing" ? { ...task, state: "todo" as const, owner: null, ownerTitle: null, plan: null, updatedAt: now } : task)), claims: current.claims.filter((claim) => claim.agentId !== "term_ui_old") }), "lead", 30);
  run = step(run, (current, now) => upsertMember(current, { role: "ui", agentId: "term_ui", title: "ui 2", task: "" }, now), "lead", 5);
  run = step(run, (current, now) => ok(claimTask(current, "term_ui", "T3", now)), "term_ui", 20);
  run = step(run, (current, now) => ok(submitPlan(current, "term_ui", "T3", "Same plan as approved before: existing tokens, dark values under html.dark, axe audit.", now)), "term_ui", 25);
  run = step(run, (current, now) => ok(reviewPlan(current, "T3", true, "Approved, as before.", now)), "lead", 20);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T3"], true, now), "plugin", 3);
  run = step(run, (current, now) => ok(claimTask(current, "term_api", "T4", now)), "term_api", 10);
  run = step(run, (current, now) => ok(submitPlan(current, "term_api", "T4", "Inline script in index.html reads localStorage.theme (mirrored from the API) and sets html.className before CSS loads.", now)), "term_api", 30);
  run = step(run, (current, now) => ok(reviewPlan(current, "T4", true, "", now)), "lead", 25);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T4"], true, now), "plugin", 3);
  run = step(run, (current, now) => ok(completeTask(current, "term_api", "T4", "Boot script sets the class from localStorage before the stylesheet; the API mirrors the value on save.", now)), "term_api", 80);
  run = step(run, (current, now) => ok(addPost(current, { author: "tester", agentId: "term_test", kind: "finding", text: "With the dark theme saved, a hard reload still shows a white frame for ~80 ms: the boot script runs after theme.css is requested.", to: ["api", "lead"], files: ["src/boot.ts"] }, now)), "term_test", 50);
  run = step(run, (current, now) => ok(rejectTask(current, "T4", "The boot script runs after theme.css starts loading; a dark user still sees a white flash on hard reload.", now)), "lead", 30);
  run = step(run, (current, now) => ok(updateTasks(current, [{ id: "T6", state: "dropped" }], now)), "lead", 20);
  run = step(run, (current, now) => ok(completeTask(current, "term_ui", "T3", "All colors now come from tokens.ts; dark values live under html.dark. axe: 0 contrast issues in either theme.", now)), "term_ui", 90);
  run = step(run, (current, now) => ok(addPost(current, { author: "ui", agentId: "term_ui", kind: "done", text: "T3 done: tokens everywhere, dark palette in place, axe clean.", to: ["lead"], files: ["src/ui/theme.css", "src/ui/tokens.ts"] }, now)), "term_ui", 5);
  // Reads and inbox deliveries.
  run = step(run, (current, now) => updateMember(current, "term_api", { readSeq: current.posts.at(-1)!.seq }, now), "term_api", 10);
  run = step(run, (current, now) => markInbox(current, "term_test", 3, now), "plugin", 2);
  run = step(run, (current, now) => updateMember(current, "term_test", { readSeq: 4 }, now), "term_test", 6);
  // Round 2.
  run = step(run, (current, now) => ({ ...current, members: current.members.map((member) => (member.retired ? member : { ...member, state: "done" as const })) }), "plugin", 20);
  run = step(run, (current, now) => startRound(current, now), "plugin", 4);
  run = step(run, (current, now) => ok(claimTask(current, "term_ui", "T2", now)), "term_ui", 15);
  run = step(run, (current, now) => ok(submitPlan(current, "term_ui", "T2", "A Segmented control (Light / Dark / System) in Appearance; optimistic update, rollback on API error; matchMedia listener while System is on.", now)), "term_ui", 40);
  run = note(run, [{ component: "plans", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: "T2", note: "" }]);
  run = step(run, (current, now) => ok(claimTask(current, "term_api", "T4", now)), "term_api", 12);
  run = step(run, (current, now) => ok(submitPlan(current, "term_api", "T4", "Move the boot script into <head> before the stylesheet link, and read the cookie mirror so it works before JS bundles load.", now)), "term_api", 35);
  run = step(run, (current, now) => ok(reviewPlan(current, "T4", true, "Yes. Add a test for the cookie fallback.", now)), "lead", 25);
  run = step(run, (current, now) => markVerdictsDelivered(current, ["T4"], true, now), "plugin", 3);
  run = step(run, (current, now) => claimPaths(current, "term_api", ["index.html"], now).run, "term_api", 6);
  run = note(run, [{ component: "claims", action: "conflict", direction: "in", from: "term_test", to: [], subject: "src/boot.ts", note: "held by api" }], 8);
  run = step(run, (current, now) => ok(addPost(current, { author: "tester", agentId: "term_test", kind: "update", text: "Waiting for T2 before I write the E2E test; drafting the fixtures meanwhile.", to: ["lead"], files: [] }, now)), "term_test", 10);
  return {
    run,
    extra: {
      term_api: { agent: "codex", model: "gpt-5.1-codex", live: "working" },
      term_ui_old: { agent: "claude", model: "haiku", live: null },
      term_ui: { agent: "claude", model: "sonnet", live: "blocked" },
      term_test: { agent: "gemini", model: "gemini-2.5-pro", live: "waiting" },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// A delegation run: two splits (the first with an overlap warning), three sub-agents, one reused for a follow-up, one
// that needed attention, and the lead's summaries.

function delegationRun(): { run: Run; extra: Record<string, Extra> } {
  clock = 0;
  let run = createRun({ id: "RDELEGDEMO", leadAgentId: "term_lead2", workspaceId: "w", mode: "delegation", title: "Audit the three services for missing request timeouts and add them", reason: "Three independent services in separate folders: each sub-agent can audit and fix one alone.", now: at() });
  run = logEvents(run, traceRun(null, run, "lead"), at());
  const packets = [
    { role: "billing", agentId: "term_bill", title: "billing", task: "Audit services/billing for outgoing HTTP calls without a timeout. Add a 10 s timeout to each (use the shared httpClient options). Report the files you changed and any call you left alone, with why." },
    { role: "search", agentId: "term_search", title: "search", task: "Audit services/search for outgoing HTTP and gRPC calls without a deadline. Add 5 s deadlines. Report the files you changed." },
    { role: "notify", agentId: "term_notify", title: "notify", task: "Audit services/notify (email + push providers) for calls without a timeout. Add 15 s timeouts and a retry on 503 only. Report the files you changed." },
  ];
  run = step(run, (current, now) => addBatch(current, { title: "Audit the three services for missing request timeouts and add them", reason: run.reason, warnings: ["billing and notify both list shared/http"], followUp: false }, now), "lead", 5);
  for (const [index, packet] of packets.entries()) {
    run = step(run, (current, now) => {
      const added = ok(addTasks(current, [{ title: packet.task.slice(0, 90), detail: packet.task, role: packet.role }], "lead", now));
      const id = `T${index + 1}`;
      let next = upsertMember(added, packet, now);
      next = { ...next, tasks: next.tasks.map((task) => (task.id === id ? { ...task, state: "doing" as const, owner: packet.agentId, ownerTitle: packet.title } : task)) };
      return attachPacket(next, id);
    }, "lead", 3);
    run = note(run, [{ component: "contexts", action: "start", direction: "out", from: "plugin", to: [packet.agentId], subject: packet.role, note: index === 1 ? "codex/gpt-5.1-codex" : "claude/sonnet" }], 1);
  }
  run = step(run, (current, now) => updateMember(current, "term_notify", { state: "attention" }, now), "plugin", 50);
  run = step(run, (current, now) => updateMember(current, "term_notify", { state: "working" }, now), "plugin", 40);
  run = step(run, (current, now) => finishMember(current, "term_search", "completed", "Added 5 s deadlines to 7 calls in services/search (client.ts, indexer.ts, suggest.ts). The bulk reindex call keeps its 60 s deadline: it streams for minutes by design.", now), "term_search", 140);
  run = step(run, (current, now) => finishMember(current, "term_bill", "completed", "services/billing: 4 calls had no timeout (stripe.ts ×2, invoices.ts, tax.ts); all now use httpClient with timeout 10 s. Left webhooks.ts alone: it only receives requests.", now), "term_bill", 60);
  run = step(run, (current, now) => finishMember(current, "term_notify", "completed", "services/notify: email (ses.ts) and push (apns.ts, fcm.ts) now time out after 15 s and retry once on 503. Note: shared/http had a default of 0 (no timeout); I did not change it, the other services may rely on it.", now), "term_notify", 75);
  run = step(run, (current, now) => markCollected(current, now), "lead", 20);
  run = step(run, (current, now) => summarizeBatch(current, "All three services now set timeouts on outgoing calls:\n• billing: 4 calls → 10 s (stripe, invoices, tax)\n• search: 7 calls → 5 s; the bulk reindex keeps 60 s on purpose\n• notify: email and push → 15 s with one retry on 503\n\nOpen point: shared/http still defaults to no timeout. Changing that default would cover new code too; it needs a decision since every service uses it.", now), "lead", 45);
  // A follow-up to one member, reusing its context.
  run = step(run, (current, now) => startBatch(current, now), "lead", 120);
  run = step(run, (current, now) => addBatch(current, { title: "Set a 30 s default timeout in shared/http", reason: "", warnings: [], followUp: true }, now), "lead", 2);
  run = step(run, (current, now) => {
    const added = ok(addTasks(current, [{ title: "Set a 30 s default timeout in shared/http and keep explicit timeouts as they are", detail: "In shared/http/client.ts set the default timeout to 30 s. Calls that pass their own timeout keep it. Run the whole test suite and report failures.", role: "notify" }], "lead", now));
    let next = upsertMember(added, { ...packets[2]!, task: "In shared/http/client.ts set the default timeout to 30 s. Calls that pass their own timeout keep it. Run the whole test suite and report failures." }, now);
    next = { ...next, tasks: next.tasks.map((task) => (task.id === "T4" ? { ...task, state: "doing" as const, owner: "term_notify", ownerTitle: "notify" } : task)) };
    return attachPacket(next, "T4");
  }, "lead", 3);
  run = note(run, [{ component: "contexts", action: "continue", direction: "out", from: "plugin", to: ["term_notify"], subject: "notify", note: "" }], 1);
  return {
    run: normalizeRun(run),
    extra: {
      term_bill: { agent: "claude", model: "sonnet", live: "waiting" },
      term_search: { agent: "codex", model: "gpt-5.1-codex", live: "done" },
      term_notify: { agent: "claude", model: "sonnet", live: "working" },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------

const fixtures: Record<string, RunDetail> = {};
const team = teamRun();
fixtures[team.run.id] = detailOf(team.run, (id) => team.extra[id] ?? { agent: null, model: null, live: null });
const delegation = delegationRun();
fixtures[delegation.run.id] = detailOf(delegation.run, (id) => delegation.extra[id] ?? { agent: null, model: null, live: null });

// Keep the report context fixed while varying recorded provenance and signals.
const plan: NonNullable<Run["plan"]> = {
  template: "conductor-plan v1",
  path: "docs/plans/M2F5.5-PlanTemplate.md",
  digest: "4c0ffee91b62".padEnd(64, "0"),
  phase: 2,
  phases: 2,
  source: "lead-draft",
  labels: [14, 15, 16, 17],
  entry: null,
  review: "required-passed",
};
const populated: PlanSignals = {
  seeded: 4, added: { member: 2, lead: 1 }, sentBack: 3, sentBackTasks: ["T2", "T3"],
  feedback: [
    { task: "T2", round: 1, by: "term_test", text: "Verify that a run without saved counters is shown as not recorded. Compare it with a new template run whose counters were recorded as zero, and include both views in the evidence. Keep the source path, digest and phase visible, then open the feedback at a narrow width to check it wraps.".slice(0, 280) },
    { task: "T3", round: 2, by: "plugin", text: "Recheck the focused test output before closing the task." },
  ],
  feedbackDropped: 1, planReturns: 1, drops: 1, reassigns: 2, roleChanges: 1,
  stalled: [{ task: "T3", round: 1 }], roundsPlanned: 2, roundsEntered: 2,
};
const reportRuns: Run[] = [
  { ...team.run, id: "f55-zero", plan, signals: emptySignals() },
  { ...team.run, id: "f55-feedback", plan, signals: populated },
  { ...team.run, id: "f55-legacy", plan: undefined, signals: undefined },
  { ...team.run, id: "f55-non-template", plan: undefined, signals: populated },
];
for (const run of reportRuns) {
  fixtures[run.id] = detailOf(run, (id) => team.extra[id] ?? { agent: null, model: null, live: null });
}

const active = {
  ...fixtures[team.run.id]!,
  id: "outcome-active",
  title: "Dark mode for the settings page",
  reason: "",
  createdAt: "2026-11-16T09:00:00.000Z",
  updatedAt: "2026-11-16T10:00:00.000Z",
};
const closed: RunDetail = {
  ...active,
  status: "closed",
  endedAt: "2026-11-16T09:35:00.000Z",
  endReason: "lead-closed",
  outcome: "done",
  outcomeBy: "plugin",
  derivedOutcome: "done",
};
const override: RunDetail = {
  ...closed,
  outcome: "partial",
  outcomeBy: "lead",
  outcomeNote: "Export to PDF still missing",
};
const outcomes: Record<string, RunDetail> = {
  active,
  done: closed,
  partial: { ...closed, outcome: "partial", derivedOutcome: "partial" },
  failed: { ...closed, outcome: "failed", derivedOutcome: "failed", endReason: "lead-gone" },
  cancelled: { ...closed, outcome: "cancelled", derivedOutcome: "cancelled", endReason: "replaced" },
  legacy: { ...closed, endedAt: null, endReason: null, outcome: null, derivedOutcome: null, outcomeBy: null },
  override,
  "long-note": { ...override, outcomeNote: "Export to PDF still missing: the acceptance criteria said the report could be saved as a PDF file, and the run only wrote a Markdown summary next to it, so the last task was sent back and the run ended with one task unfinished." },
  archived: { ...closed, archived: true },
};
for (const [name, run] of Object.entries(outcomes)) {
  const id = `outcome-${name}`;
  fixtures[id] = { ...run, id };
}

if (process.argv.slice(2).includes("--real-runs")) {
  const root = conductorStateRoot();
  const stores = [];
  if (existsSync(root)) {
    validateStateFile(join(root, "current.json"));
    validateStateFile(join(root, "client-paths"));
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name === "current.json" || entry.name === "client-paths") continue;
      // Include malformed entries at namespace names so validation rejects them, rather than silently skipping them.
      if (!entry.isDirectory() && !entry.isSymbolicLink() && !/^[0-9a-f]{12}$/.test(entry.name)) continue;
      const dir = join(root, entry.name);
      stores.push({ dir, files: validateStorePaths(dir) });
    }
  }
  // Validate every namespace before reading any record or writing output.
  for (const { dir, files } of stores) {
    if (!files.length) continue;
    let index: { members?: Record<string, { agent: string; model?: string }> } = {};
    try { index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")); } catch {}
    for (const file of files) {
      const run = normalizeRun(JSON.parse(readFileSync(file, "utf8")) as Run);
      const lives = ["working", "waiting", "done", "blocked"];
      fixtures[run.id] = detailOf(run, (id) => {
        const record = index.members?.[id];
        return { agent: record?.agent ?? null, model: record?.model ?? null, live: run.members.find((member) => member.agentId === id)?.state === "working" ? "working" : lives[(id.charCodeAt(6) ?? 0) % 3]! };
      });
    }
  }
}

const planPath = "docs/plans/X.md";
const planDigest = `sha256:ab12cd34${"0".repeat(56)}`;
const pendingBrief: PendingBriefView = {
  brief: { title: "Ship the settings page", goal: "Build and verify the accepted plan.", acceptance: [], requirements: [], constraints: [], outOfScope: [] },
  roles: ["builder"], rounds: 1, planApproval: false, tasks: [], at: "2026-12-08T14:00:00Z", confirmed: false,
  revision: `sha256:${"1".repeat(64)}`,
  plan: { template: "conductor-plan v1", path: planPath, digest: planDigest, phase: 1, phases: 1, source: "start-plan", labels: [], entry: null, review: "not-required" },
};
const grant: ApprovalView = {
  id: "APR-ab12cd34", kind: "plan", version: 1, planDigest, scope: { repo: "project", planPath, phase: 1 },
  principal: { type: "owner", via: "panel" }, authority: { policy: "owner-v1", allows: ["start-plan"] },
  grantedAt: "2026-12-08T14:02:00Z", expiresAt: "2026-12-09T14:02:00Z", state: "granted", status: "granted", usedBy: null,
};
const terminalRequest: Omit<GrantRequestView, "openedAt" | "expiresAt"> = {
  requestId: "approval-request", code: "482913", action: "grantApproval", target: `${planPath} · phase 1`,
  detail: `Project project\n${planDigest} · not-required`,
};
const approval = { pendingBrief, grant, terminalRequest };

function sidebarRow(id: string, run: RunDetail, fields: Partial<RunListEntry> = {}): RunListEntry {
  return {
    id, archived: run.archived, mode: run.mode, status: run.status, title: run.title,
    outcome: run.outcome, outcomeBy: run.outcomeBy, endReason: run.endReason, endedAt: run.endedAt,
    createdAt: "2026-12-07T18:00:00Z", updatedAt: "2026-12-08T15:00:00Z",
    leadAgentId: "sidebar-lead", projectId: "project", projectPath: "/project/settings", projectName: "web", team: "web",
    tasks: { done: run.tasks.filter((task) => task.state === "done").length, total: run.tasks.length },
    members: {
      total: run.members.length,
      working: run.members.filter((member) => member.state === "working").length,
      attention: run.members.filter((member) => member.state === "attention").length,
      failed: run.members.filter((member) => member.state === "failed").length,
    },
    ...fields,
  };
}

const sidebarActive: RunDetail = {
  ...active,
  title: "Keyboard shortcuts help",
  leadAgentId: "sidebar-lead",
  members: [
    { ...active.members[0]!, role: "api", agentId: "member-api", title: "api#7C20", state: "working" },
    { ...active.members[0]!, role: "tester", agentId: "member-tester", title: "tester#3B9E", state: "done" },
    { ...active.members[0]!, role: "ui", agentId: "member-ui", title: "ui#D402", state: "attention" },
  ],
  tasks: active.tasks.slice(0, 5).map((task, index) => ({
    ...task, state: (["doing", "doing", "todo", "done", "done"] as const)[index]!,
  })),
};
const sidebarFactories: RunFactory[] = [
  { itemId: "item-142", itemLabel: "#142", itemTitle: "Dark mode toggle", itemStatus: "working", workstreamId: "development", workstreamName: "Development", workstreamColor: "#576deb", blockId: "build", blockTitle: "Build", stageNumber: "1", round: 1, limit: 3, extra: 0, waitingOn: null },
  { itemId: "item-57", itemLabel: "#57", itemTitle: "Login loop on Safari", itemStatus: "working", workstreamId: "support", workstreamName: "Support", workstreamColor: "#e69649", blockId: "triage", blockTitle: "Triage", stageNumber: "1", round: 1, limit: 3, extra: 0, waitingOn: null },
];
const sidebarRuns = [
  sidebarRow("outcome-active", sidebarActive, { createdAt: "2026-12-08T14:00:00Z" }),
  sidebarRow("sidebar-sibling", active, { title: "Review keyboard navigation", leadAgentId: "sidebar-sibling", projectPath: "/project/feature" }),
  sidebarRow("sidebar-other", active, { title: "Triage login reports", leadAgentId: "sidebar-other", projectId: "other-project", projectPath: "/project/other", projectName: "support", team: "support" }),
  sidebarRow("factory-dark", active, { title: "#142 Dark mode toggle", factory: sidebarFactories[0], leadAgentId: "factory-dark-lead", createdAt: "2026-12-08T15:00:00Z", members: { total: 1, working: 1, attention: 0, failed: 0 } }),
  sidebarRow("factory-login", active, { title: "#57 Login loop on Safari", factory: sidebarFactories[1], leadAgentId: "factory-login-lead", createdAt: "2026-12-08T16:35:00Z", members: { total: 1, working: 1, attention: 0, failed: 0 } }),
  sidebarRow("outcome-done", closed, { title: "Polish the settings page", endedAt: "2026-12-08T14:32:00Z" }),
  sidebarRow("outcome-partial", outcomes.partial!, { title: "Export the run report", endedAt: "2026-12-08T11:00:00Z", archived: true }),
  sidebarRow("outcome-cancelled", outcomes.cancelled!, { title: "Replace the old navigation", endedAt: "2026-12-08T00:00:00Z" }),
  sidebarRow("outcome-failed", outcomes.failed!, { title: "Yesterday's failed run", endedAt: "2026-12-07T23:59:00Z" }),
  sidebarRow("outcome-legacy", outcomes.legacy!, { title: "Legacy closed run" }),
];
const sidebarBrief: PendingBriefView = {
  ...pendingBrief,
  at: "2026-12-08T16:59:20Z",
  plan: null,
  brief: { ...pendingBrief.brief, requirements: ["Support keyboard navigation", "Use existing controls"], acceptance: ["Keyboard focus is visible", "Shortcuts work in the sidebar"] },
  roles: ["ui", "tester"], rounds: 2,
  tasks: [
    { title: "Design keyboard shortcuts", detail: "", role: "ui", after: [], files: [] },
    { title: "Implement shortcut handling", detail: "", role: "ui", after: [], files: [] },
    { title: "Verify keyboard navigation", detail: "", role: "tester", after: [], files: [] },
  ],
};

writeFileSync(new URL("./fixtures.js", import.meta.url), `// Generated by dev/make-fixtures.ts\nwindow.__FIXTURES = ${JSON.stringify(fixtures)};\nwindow.__APPROVAL_FIXTURES = ${JSON.stringify(approval)};\nwindow.__SIDEBAR_FIXTURES = ${JSON.stringify({ runs: sidebarRuns, active: sidebarActive, brief: sidebarBrief })};\nwindow.__APPROVALS_FIXTURES = ${JSON.stringify({ worker: APPROVALS_FIXTURES, design: APPROVALS_DESIGN_FIXTURES, at: APPROVALS_FIXTURE_AT, projectId: APPROVALS_FIXTURES.factory.scope.projectId })};\n`);
console.log(Object.values(fixtures).map((run) => `${run.id} ${run.mode} ${run.status} members=${run.members.length} tasks=${run.tasks.length} posts=${run.posts.length} events=${run.events.length}`).join("\n"));
