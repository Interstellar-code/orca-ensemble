import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrcaAdapter, type OrcaWorker, type WorkspaceRow } from "../src/worker/adapter";
import { createApi, createApprovalReads, fitState, STATE_BUDGET_BYTES } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, OWNER_ACTION_NAMES } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { endOrphanedRuns, handleShim, initCollaboration, onAgentStatus } from "../src/worker/collab";
import { LAUNCH_MARKER, onAgentLaunch, onAgentPrompt, parseDirective, shellQuote, shellTokens, shellWords, type HookDeps } from "../src/worker/hooks";
import activateWorker, { deactivate as deactivateWorker } from "../src/worker/main";
import { detectOrchestration, resetOrchestrationSupport } from "../src/worker/orchestra";
import { countApprovalsToday, Store, type LeadSession } from "../src/worker/store";
import { EventLog } from "../src/worker/event-log";
import { IntakeStore } from "../src/worker/intake-store";
import { WorkItems } from "../src/worker/work-items";
import { lastReplyFromScreen, typedAfter } from "../src/worker/transcripts";
import { dataDir } from "../src/shared/paths";
import { addTasks, claimTask, completeTask, createRun, endRun, finishMember, updateMember, upsertMember, type Run } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { logEvents } from "../src/shared/flow";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { checkTeam, type Team } from "../src/shared/team";

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};
const unexpectedIntakeCall = async (): Promise<never> => {
  throw new Error("Unexpected intake API call in test");
};
const intake = {
  intakeStatus: unexpectedIntakeCall,
  intakeAdd: unexpectedIntakeCall,
  intakeResume: unexpectedIntakeCall,
  intakeAddOutcome: unexpectedIntakeCall,
  intakeIssues: unexpectedIntakeCall,
  intakeSend: unexpectedIntakeCall,
  intakeSendOutcome: unexpectedIntakeCall,
  intakePending: unexpectedIntakeCall,
  intakeSweep: unexpectedIntakeCall,
  intakeAutomations: unexpectedIntakeCall,
  factoryPending: unexpectedIntakeCall,
};

/** Orca without Orca: launches become terminal ids, sends are recorded, every agent is alive. */
class FakeOrca extends OrcaAdapter {
  launched: { terminalId: string; agent: string; model?: string; prompt: string; surface: string }[] = [];
  sent: { terminalId: string; text: string }[] = [];
  private next = 1;
  constructor() {
    super(worker);
  }
  override async listWorkspaces(): Promise<WorkspaceRow[]> {
    return [];
  }
  override async launch(input: { path: string; agent: string; model?: string; effort?: string; prompt: string; surface?: "chat" | "terminal" }) {
    const terminalId = `term_m${this.next++}`;
    const surface = input.surface ?? "terminal";
    this.launched.push({ terminalId, agent: input.agent, model: input.model, prompt: input.prompt, surface });
    this.agents.set(terminalId, { terminalId, title: null, agent: input.agent, state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    return { terminalId, surface, note: null };
  }
  override async send(terminalId: string, text: string) {
    this.sent.push({ terminalId, text });
    this.noteWorking(terminalId);
    return true;
  }
  /** Terminals that were closed: no agent row, not alive. */
  gone = new Set<string>();
  override async listAgents() {
    return [...this.agents.values()].filter((row) => !this.gone.has(row.terminalId ?? ""));
  }
  override async terminalAlive(terminalId?: string) {
    return !this.gone.has(terminalId ?? "");
  }
  /** The agent is busy in a turn of its own (a background command woke it). */
  busy(terminalId: string) {
    const row = this.agents.get(terminalId)!;
    this.agents.set(terminalId, { ...row, state: "working", at: Date.now() });
  }
  override async readTerminal() {
    return [] as string[];
  }
  override async runCli<T>(_args?: string[]): Promise<T> {
    return {} as T;
  }
  /** Help and other non-JSON probes answer like any other call (the CLI is "there"). */
  override async rawCli(args: string[]): Promise<string> {
    await this.runCli(args);
    return "";
  }
  override async piModels() {
    return ["fluxcode-国模/deepseek-v4.1-flash", "fluxcode-国模/qwen-max"];
  }
  idle(terminalId: string) {
    const row = this.agents.get(terminalId)!;
    this.agents.set(terminalId, { ...row, state: "done", at: Date.now() });
  }
}

/** Orca from before its orchestration: every verb is unknown to it. */
class PlainOrca extends FakeOrca {
  override async runCli<T>(args: string[]): Promise<T> {
    if (args[0] === "orchestration") throw new Error(`error: unknown command 'orchestration'`);
    return super.runCli<T>(args);
  }
}

/** An orca CLI that can't be run at all (not found, or every call fails): each call rejects. */
class OfflineOrca extends FakeOrca {
  calls: string[][] = [];
  override async runCli<T>(args: string[]): Promise<T> {
    this.calls.push(args);
    throw new Error("The orca CLI was not found next to Orca.");
  }
}

/** The CLI verb of a call, such as "orchestration send". */
const verb = (args: string[]) => args.slice(0, 2).join(" ");

/**
 * Orca with its orchestration: the CLI answers per verb from `responses` (a value, or a function of the call's args,
 * which may throw); a verb without one answers `{}`, so the support probe (`worker-start --help`) succeeds.
 */
class OrchestratingOrca extends FakeOrca {
  responses = new Map<string, unknown>();
  calls: string[][] = [];
  override async runCli<T>(args: string[]): Promise<T> {
    this.calls.push(args);
    const head = verb(args);
    if (this.responses.has(head)) {
      const answer = this.responses.get(head);
      if (typeof answer === "function") return (answer as (args: string[]) => unknown)(args) as T;
      return answer as T;
    }
    return {} as T;
  }
  /** The calls of one verb, without the support probe (`--help`). */
  callsOf(head: string): string[][] {
    return this.calls.filter((args) => verb(args) === head && !args.includes("--help"));
  }
}

const team = (mode: Team["mode"]): Team => {
  const checked = checkTeam({
    version: 1,
    name: "notes",
    mode,
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    roles: [
      { name: "writer", agent: "claude", model: "haiku", folders: ["notes"], instructions: "Writes notes.", surface: "terminal" },
      { name: "checker", agent: "codex", model: "gpt-5.5", folders: ["checks"], instructions: "Writes checks.", surface: "terminal" },
    ],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

let fake: FakeOrca;
let store: Store;
let root: string;

const lead = (mode: Team["mode"]): LeadSession => ({
  terminalId: "lead1",
  workspaceId: "w",
  path: root,
  projectId: null,
  projectName: "proj",
  source: { kind: "inline" },
  team: team(mode),
  mode: null,
  locked: null,
  roles: [],
  brief: null,
  agentSessionId: null,
  createdAt: new Date().toISOString(),
  endedAt: null,
});

const shim = (terminalId: string, command: string, input: unknown = {}) => handleShim({ command, input, terminalId, workspaceId: "w", userDataPath: null, cwd: root });

function factoryApi(runStore = store, adapter: OrcaAdapter = fake) {
  const dir = join(root, ".data");
  const workItems = new WorkItems(dir);
  const eventLog = new EventLog(dir);
  const api = createApi({ adapter, store: runStore, workItems, eventLog, intake, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  return { api, workItems, eventLog };
}

describe("approval reads and owner confirmation", () => {
  const projectId = "queue-project";
  const at = "2026-12-08T15:00:00.000Z";
  const now = "2026-12-08T17:00:00.000Z";
  const panelContext = { caller: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };

  function sources() {
    const workItems = new WorkItems(store.dir);
    const eventLog = new EventLog(store.dir);
    const journal = new ApprovalJournal(store.dir);
    const factoryWriter = new FactoryWriter(workItems, eventLog, () => now);
    const development = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
    const settings = defaultFactorySettings();
    const project = { root, settings: { ...settings, gates: { ...settings.gates, planApproval: true } }, flows: { development: { flow: development } } };
    const host = vi.spyOn(worker.host, "call").mockImplementation(async <T,>(method: string) => {
      if (method === "project.list") return { projects: [{ id: projectId, name: "Queue project", path: root, hostId: "local", kind: "folder" }] } as T;
      return {} as T;
    });
    vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "ws-queue", kind: "folder", name: "Queue", project: "Queue project", projectId, path: root, branch: null, hostId: "local" }]);
    const last = async () => (await journal.current())?.record ?? null;
    const deps = { adapter: fake, store, workItems, eventLog };
    const reads = createApprovalReads(deps, { project: async (id) => id === projectId ? project : null, clock: () => now, last });
    const api = createApi({ ...deps, approvalReads: reads, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
    return { api, reads, workItems, eventLog, journal, project, factoryWriter, host, last };
  }

  function ownerRegistry(source: ReturnType<typeof sources>) {
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    const approvals = new ApprovalService(store.dir, { writer: source.factoryWriter, clock: () => now, openVisit: async () => null });
    const notify = vi.fn(async () => false);
    const fail = async (): Promise<never> => { throw new Error("Unexpected gate or item mutation"); };
    const registry = createOwnerRegistry({
      store, approvals, notify, changed: () => undefined, resolveTeam: async () => null,
      workspace: async () => ({ ok: true, root, projectId }),
      queue: { reads: source.reads, journal: source.journal, writer: source.factoryWriter, clock: () => now, leads: () => store.leads(),
        gates: { last: source.last, prepareUndo: fail, perform: fail, recover: fail }, items: { perform: fail, recover: fail } },
    });
    registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } });
    return { registry, approvals, notify, handlers, confirm: (input: unknown, context: unknown = panelContext) => handlers.get("api.confirmBriefCard")!(input, context) };
  }

  async function pendingBrief(terminalId = "lead1") {
    const brief = { title: "Keyboard shortcuts", goal: "Show the shortcuts", requirements: [], acceptance: ["Opens"], constraints: [], outOfScope: [] };
    await store.setLead({ ...lead("team"), terminalId, projectId, brief: { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at } });
  }

  it("registers only verified queue writes, saves without a grant and distinguishes failed notification from start", async () => {
    const source = sources();
    const { registry, approvals, confirm, notify, handlers } = ownerRegistry(source);
    try {
      await pendingBrief();
      const [card] = (await source.api.approvals({ projectId })).cards;
      const input = { projectId, cardId: card.id, revision: card.revision };
      for (const action of OWNER_ACTION_NAMES) expect(source.api).not.toHaveProperty(action);
      for (const raw of ["gateDecide", "retry", "reopen"]) expect(handlers.has(`api.${raw}`)).toBe(false);
      expect(await confirm(input, { caller: { surface: "panel", contributionId: "another-panel" } })).toMatchObject({ ok: false, error: "not-owner" });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBeUndefined();
      expect(await confirm(input)).toMatchObject({ ok: true, briefConfirmation: { saved: true, notified: false, started: false }, last: { undoable: false } });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBe("panel");
      expect(notify).toHaveBeenCalledTimes(1);
      expect(await approvals.readApprovalRecords()).toEqual([]);
      expect((await source.eventLog.list({ scope: { projectId }, kind: ["you"] })).events).toMatchObject([{ action: "brief-confirmed", projectId }]);
      expect((await source.api.approvals({ projectId })).cards).toEqual([]);
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it.each(["changed", "factory"] as const)("refuses a prepared brief that becomes %s inside the index mutation", async (change) => {
    const source = sources();
    const { registry, confirm, notify } = ownerRegistry(source);
    try {
      await pendingBrief();
      const [card] = (await source.api.approvals({ projectId })).cards;
      const update = store.updateIndex.bind(store);
      vi.spyOn(store, "updateIndex").mockImplementationOnce((mutation) => update((index) => {
        const current = index.leads.lead1!;
        index.leads.lead1 = change === "factory"
          ? { ...current, factory: { itemId: "factory", blockId: "plan", briefDigest: "held" } }
          : { ...current, brief: { ...current.brief!, at: now } };
        mutation(index);
      }));
      expect(await confirm({ projectId, cardId: card.id, revision: card.revision })).toMatchObject({ ok: false, error: change === "factory" ? "gone" : "stale" });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
      expect((await source.eventLog.list({ scope: { projectId }, kind: ["you"] })).events).toEqual([]);
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it("opens only the current scoped plan and resolves an Open-only item without accepting client targets", async () => {
    const source = sources();
    try {
      const planItem = await source.workItems.create({ title: "Plan", kind: "feature", source: "manual", projectId, projectPath: root }, at);
      const entered = step({ ...source.project, at, itemId: planItem.id, projectId }, null,
        { type: "enter", receiptId: "gate-entry", workstream: "development", block: "pgate", at }).state!;
      const planPath = "docs/plans/feature.md";
      const digest = `sha256:${"a".repeat(64)}`;
      await source.workItems.setFlowState(planItem.id, { ...entered, workspacePath: root, planImport: {
        repo: projectId, canonicalPath: planPath, phase: null, digest, review: "required-passed", labels: [1], tasks: [{ title: "Build" }],
      } }, "needs", at, { expectedRevision: 0, openVisit: { workstream: "development", stage: "pgate" } });
      const openOnly = await source.workItems.create({ title: "Broken flow", kind: "feature", source: "manual", projectId }, at);
      await source.workItems.setFlowState(openOnly.id, { ...entered, awaiting: { kind: "escalation", code: "flow-problems", reason: "Broken flow", at } }, "escalated", at);
      const { cards, counts } = await source.api.approvals({ projectId });
      expect(counts).toMatchObject({ waitingOnYou: 1, escalated: 1 });
      const plan = cards.find(({ kind }) => kind === "plan-gate")!;
      const escalation = cards.find(({ kind }) => kind === "escalation")!;
      const input = { projectId, cardId: plan.id, revision: plan.revision, kind: "plan" as const };
      expect(await source.api.openApprovalLink(input)).toEqual({ ok: true });
      expect(source.host).toHaveBeenCalledWith("editor.open", { workspaceId: "ws-queue", path: planPath });
      expect(await source.api.openApprovalLink({ ...input, projectId: "wrong" })).toMatchObject({ ok: false, error: "gone" });
      expect(await source.api.openApprovalLink({ ...input, revision: "old" })).toMatchObject({ ok: false, error: "stale" });
      expect(await source.api.openApprovalLink({ ...input, kind: "lead" })).toMatchObject({ ok: false, error: "unsupported" });
      const forged = { ...input, path: "/other/project/secret" };
      expect(await source.api.openApprovalLink(forged)).toMatchObject({ ok: false, error: "unsupported" });
      expect(await source.api.openApprovalLink({ projectId, cardId: escalation.id, revision: escalation.revision, kind: "item" })).toEqual({ ok: true, target: { kind: "item", itemId: openOnly.id } });
      vi.spyOn(fake, "openFile").mockRejectedValueOnce(new Error("Editor unavailable"));
      expect(await source.api.openApprovalLink(input)).toMatchObject({ ok: false, error: "host-failed", message: "Editor unavailable" });
    } finally {
      source.host.mockRestore();
    }
  });
});

it("projects repository identity for state and live and archived runs without changing checkout filters", async () => {
  const rows = [
    { id: "w-main", kind: "folder" as const, name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null },
    { id: "w-tree", kind: "worktree" as const, name: "tree", project: "a", projectId: "project-a", path: "/repo/tree", branch: null, hostId: null },
    { id: "w-other", kind: "worktree" as const, name: "other", project: "b", projectId: "project-b", path: "/repo/other", branch: null, hostId: null },
    { id: "w-reused", kind: "worktree" as const, name: "reused", project: "b", projectId: "project-b", path: "/repo/gone", branch: null, hostId: null },
  ];
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue(rows);
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
  vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
  const sessions = [
    { ...lead("team"), terminalId: "main", workspaceId: "w-main", path: "/repo/main" },
    { ...lead("team"), terminalId: "tree", workspaceId: "w-tree", path: "/repo/tree" },
    { ...lead("team"), terminalId: "other", workspaceId: "w-other", path: "/repo/other" },
    { ...lead("team"), terminalId: "gone", workspaceId: "missing", path: "/repo/gone", projectId: "project-a" },
    { ...lead("team"), terminalId: "unknown", workspaceId: "missing", path: "/repo/tree" },
    { ...lead("team"), terminalId: "legacy", workspaceId: null, path: "/repo/tree" },
    { ...lead("team"), terminalId: "deleted", workspaceId: "project-a::/repo/deleted", path: "/repo/deleted" },
    { ...lead("team"), terminalId: "reused", workspaceId: "project-a::/repo/gone", path: "/repo/gone" },
    { ...lead("team"), terminalId: "stored", workspaceId: "project-b::/repo/gone", path: "/repo/gone", projectId: "project-a" },
  ];
  for (const [index, session] of sessions.entries()) {
    await store.setLead(session);
    let run = createRun({ id: `R${String(index + 1).padStart(8, "0")}`, leadAgentId: session.terminalId, workspaceId: session.workspaceId ?? "legacy", mode: "team", title: session.terminalId, now: "2026-01-01T00:00:00Z" });
    if (session.terminalId === "gone") run = endRun(run, { endReason: "lead-closed", now: "2026-01-02T00:00:00Z" });
    await store.create(run);
    if (session.terminalId === "gone") await store.archiveRun(run.id);
  }
  const { api } = factoryApi();
  const state = await api.state();
  expect(Object.fromEntries(state.leads.map((session) => [session.terminalId, session.projectId]))).toEqual({
    main: "project-a", tree: "project-a", other: "project-b", gone: "project-a", unknown: "project-a", legacy: "project-a", deleted: "project-a", reused: "project-a", stored: "project-a",
  });
  const page = await api.runs({ scope: "all", projectId: "project-a" });
  expect(page.entries.map((entry) => entry.leadAgentId).sort()).toEqual(["deleted", "gone", "legacy", "main", "reused", "stored", "tree", "unknown"]);
  expect(page.entries.find((entry) => entry.leadAgentId === "gone")).toMatchObject({ archived: true, projectId: "project-a" });
  expect((await api.runs({ scope: "all", projectPath: "/repo/tree" })).entries.map((entry) => entry.leadAgentId).sort()).toEqual(["legacy", "tree", "unknown"]);
  expect((await api.session({ terminalId: "deleted" }))?.projectId).toBe("project-a");
  expect((await api.runs({ scope: "all", projectId: "project-b" })).entries.map((entry) => entry.leadAgentId)).toEqual(["other"]);
});

describe("the panel state stays under the host's answer limit", () => {
  /** A factory-style session: a team with long role instructions and a run with a long event trail. */
  async function addSessions(count: number, ended: boolean, tasks = 0) {
    const heavy = checkTeam({
      version: 1, name: "ui-build", mode: "team", lead: { agent: "claude", model: "opus" },
      roles: ["planner", "builder", "reviewer"].map((name) => ({ name, agent: "claude", model: "haiku", instructions: `${name}: ${"Follow the stage brief closely. ".repeat(100)}` })),
      candidates: [{ name: "helper", agent: "codex", notes: "Good at small fixes. ".repeat(100) }],
    });
    if (!heavy.ok) throw new Error(heavy.errors.join("\n"));
    for (let index = 0; index < count; index += 1) {
      const terminalId = `${ended ? "old" : "live"}-${String(index).padStart(3, "0")}`;
      await store.setLead({ ...lead("team"), terminalId, workspaceId: "w-main", path: "/repo/main", team: heavy.team,
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, ended ? index : 1000 + index)).toISOString(), endedAt: ended ? "2026-12-02T00:00:00Z" : null });
      let run = createRun({ id: `R${ended ? "1" : "2"}${String(index).padStart(7, "0")}`, leadAgentId: terminalId, workspaceId: "w-main", mode: "team", title: terminalId, now: "2026-12-01T00:00:00Z" });
      run = logEvents(run, Array.from({ length: 80 }, (_, event) => ({ component: "tasks" as const, action: "notify" as const, direction: "out" as const, from: "plugin" as const, to: ["lead"], subject: `T${event}`, note: "A long trace note. ".repeat(20) })), "2026-12-01T00:01:00Z");
      if (tasks) run = addTasks(run, Array.from({ length: tasks }, (_, task) => ({ title: `Task ${task}: ${"detail ".repeat(20)}` })), "lead", "2026-12-01T00:02:00Z").run;
      await store.create(run);
    }
  }
  const mainWorkspace: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null };

  beforeEach(() => {
    vi.spyOn(fake, "listWorkspaces").mockResolvedValue([mainWorkspace]);
    vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
    vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
  });

  it("sends only the team facts the panel shows and a compact run for older sessions", async () => {
    await addSessions(2, false);
    await addSessions(30, true);
    const state = await factoryApi().api.state();
    expect(state.leads).toHaveLength(32);
    expect(state.trimmed).toBeUndefined();
    expect(state.leads[0]!.team).toEqual({ mode: "team", lead: { agent: "claude", model: "opus" } });
    expect(JSON.stringify(state)).not.toContain("Follow the stage brief");
    const full = state.leads.find((entry) => entry.terminalId === "live-000")!.run!;
    const old = state.leads.find((entry) => entry.terminalId === "old-000")!.run!;
    expect(full.events).toHaveLength(60);
    expect(old.events).toHaveLength(18);
    expect(old.eventCount).toBe(full.eventCount);
    expect(old.eventCount).toBeGreaterThan(18);
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(STATE_BUDGET_BYTES);
  });

  it("drops the oldest sessions and says how many when the list would still be too big", async () => {
    await addSessions(1, false);
    await addSessions(60, true, 200);
    const { api } = factoryApi();
    const state = await api.state();
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(STATE_BUDGET_BYTES);
    expect(state.leads[0]!.terminalId).toBe("live-000");
    // The list already holds at most the 40 newest sessions; the budget trims from those.
    expect(state.trimmed!.leads).toBeGreaterThan(0);
    expect(state.leads.length + state.trimmed!.leads).toBe(40);
  });

  it("fitState keeps a state that fits and trims from the end of the list when it does not", () => {
    const row = (index: number) => ({ terminalId: `t${index}`, workspaceName: "x".repeat(1000) }) as never;
    const state = { leads: Array.from({ length: 10 }, (_, index) => row(index)), planners: [], projects: [], presets: [], settings: { directive: true, defaultTeam: "" }, pluginReady: { cli: true, problems: [] }, focused: null };
    expect(fitState(state, 1_000_000)).toBe(state);
    const fit = fitState(state, 4500);
    expect(fit.leads.map((entry) => entry.terminalId)).toEqual(["t0", "t1", "t2", "t3"]);
    expect(fit.trimmed).toEqual({ leads: 6 });
  });
});

it("resolves archived rows without their lead from workspace paths", async () => {
  const row: WorkspaceRow = { id: "w-a", kind: "folder", name: "a", project: "a", projectId: "project-a", path: "/repo/a", branch: null, hostId: null };
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  await store.setLead({ ...lead("team"), terminalId: "archived-lead", path: row.path, projectId: "project-a" });
  const run = endRun(createRun({ id: "R00000001", leadAgentId: "archived-lead", workspaceId: row.id, mode: "team", title: "Archived", now: "2026-01-01T00:00:00Z" }), { endReason: "lead-closed", now: "2026-01-02T00:00:00Z" });
  await store.create(run);
  await store.archiveRun(run.id);
  vi.spyOn(store, "leads").mockReturnValue([{ ...lead("team"), terminalId: "other", projectId: "project-b" }]);
  const page = await factoryApi().api.runs({ scope: "archived", projectId: "project-a" });
  expect(page.entries).toHaveLength(1);
  expect(page.entries[0]).toMatchObject({ id: run.id, projectId: "project-a" });
});

it("persists and validates the panel project scope", async () => {
  const get = vi.spyOn(worker.storage, "get").mockResolvedValue(null);
  const set = vi.spyOn(worker.storage, "set").mockResolvedValue(undefined);
  const { api } = factoryApi();
  expect(await api.panelScope()).toBe(false);
  expect(await api.panelScope({ allProjects: true })).toBe(true);
  expect(set).toHaveBeenCalledWith("panel.allProjects", true);
  get.mockResolvedValue(true);
  expect(await api.panelScope()).toBe(true);
  await expect(api.panelScope({ allProjects: "true" as unknown as boolean })).rejects.toThrow();
});

it("persists known project identity when starting and adopting leads", async () => {
  const row: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null };
  const workspaces = vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [{ id: "project-a", path: row.path, hostId: "local" }] }) as T);
  vi.spyOn(fake, "sendIfIdle").mockResolvedValue(true);
  vi.spyOn(fake, "createWorkspace").mockResolvedValue({ terminalId: "new-tree", workspaceId: "w-tree", path: "/repo/tree", surface: "terminal", note: null });
  const { api } = factoryApi();
  const choice = { kind: "inline" as const, team: team("team") };
  const started = await api.start({ workspacePath: row.path, team: choice, request: "" });
  await api.adopt({ terminalId: "adopted", workspaceId: row.id, path: row.path, team: choice });
  workspaces.mockResolvedValue([]);
  await api.start({ projectPath: row.path, newWorkspace: { name: "tree" }, team: choice, request: "" });
  expect([store.lead(started.terminalId)?.projectId, store.lead("adopted")?.projectId, store.lead("new-tree")?.projectId]).toEqual(["project-a", "project-a", "project-a"]);
  expect((await api.state()).leads.map((entry) => entry.projectId)).toEqual(["project-a", "project-a", "project-a"]);
});

it("creates, copies, plans, starts and adopts teams at the canonical project path", async () => {
  const row: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: root, branch: null, hostId: null };
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  vi.spyOn(fake, "openFile").mockResolvedValue(undefined);
  vi.spyOn(fake, "sendIfIdle").mockResolvedValue(true);
  vi.spyOn(worker.storage, "get").mockImplementation(async (key) => key === "presets" ? [{ id: "build-preset", team: team("team") }] : null);
  const { api } = factoryApi();
  const file = ".conductor/teams/build.team.json";
  const copied = ".conductor/teams/build-2.team.json";
  const planned = ".conductor/teams/build-3.team.json";
  expect(await api.createTeam({ root, name: "Build" })).toMatchObject({ file, opened: true });
  const ignore = join(root, ".conductor", ".gitignore");
  expect(readFileSync(ignore, "utf8").split("\n").filter((line) => line && !line.startsWith("#"))).toEqual(["runs/"]);
  const customIgnore = Buffer.from("# Keep these rules\r\nruns/\r\nprivate/\r\n");
  writeFileSync(ignore, customIgnore);
  expect(await api.createTeam({ root, name: "Build", presetId: "build-preset" })).toMatchObject({ file: copied, opened: true });
  expect(readFileSync(ignore)).toEqual(customIgnore);
  expect(JSON.parse(readFileSync(join(root, copied), "utf8"))).toMatchObject({ preset: { id: "build-preset" } });
  expect(await api.planTeam({ root, goal: "Plan a build team", name: "Build" })).toMatchObject({ file: planned });
  expect(fake.launched.at(-1)?.prompt).toContain(planned);

  const choice = { kind: "file" as const, root, file: copied };
  const started = await api.start({ workspacePath: root, team: choice, request: "Build it" });
  await api.adopt({ terminalId: "adopted", workspaceId: row.id, path: root, team: choice });
  for (const id of [started.terminalId, "adopted"]) {
    expect(store.lead(id)?.source).toEqual({ kind: "file", file: copied });
  }
  const legacy = ".agents/teams/build.team.json";
  mkdirSync(join(root, dirname(legacy)), { recursive: true });
  writeFileSync(join(root, legacy), readFileSync(join(root, file)));
  await expect(api.start({ workspacePath: root, team: { ...choice, file: legacy }, request: "Build it" })).rejects.toThrow("could not be read");
});

it("includes bounded focused-project sessions beyond the global recent limit", async () => {
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w-focus", kind: "folder", name: "focus", project: "a", projectId: "project-a", path: "/repo/a", branch: null, hostId: null }]);
  vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-focus", branch: "main", displayName: "focus", terminals: [] });
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
  for (let index = 0; index < 85; index++) {
    await store.setLead({ ...lead("team"), terminalId: `lead-${index}`, path: index < 45 ? "/repo/a" : "/repo/b", projectId: index < 45 ? "project-a" : "project-b", createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString() });
  }
  const state = await factoryApi().api.state();
  expect(state.leads.filter((entry) => entry.projectId === "project-a")).toHaveLength(40);
  expect(state.leads.filter((entry) => entry.projectId === "project-b")).toHaveLength(40);
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "oat-"));
  fake = new FakeOrca();
  store = new Store(join(root, ".data"));
  await store.load();
  initCollaboration(fake, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
});

describe("openWorktree", () => {
  it.each([
    { id: "ws-review", found: true, refused: [], files: ["README.md"], result: { ok: true } },
    { id: "ws-review", found: true, refused: ["README.md"], files: ["README.md", "package.json"], result: { ok: true } },
    { id: undefined, found: true, refused: [], files: ["README.md"], result: { ok: true } },
    { id: undefined, found: false, refused: [], files: [], result: { ok: false, error: "That checkout is not a workspace in Orca." } },
    { id: undefined, found: false, refuseLookup: true, refused: [], files: [], result: { ok: false, error: "Host refused workspace lookup." } },
    { id: "ws-review", found: true, refused: ["README.md", "package.json"], files: ["README.md", "package.json"],
      result: { ok: false, error: "Host refused package.json." } },
  ])("opens entry files $files with workspace $id (path found: $found, lookup refused: $refuseLookup)", async ({ id, found, refuseLookup, refused, files, result }) => {
    const workspaces: WorkspaceRow[] = [
      { id: "ws-other", kind: "folder", name: "Other", project: "Other", projectId: "other", path: `${root}-other`, branch: null, hostId: "local" },
    ];
    if (found) workspaces.push({ id: "ws-review", kind: "folder", name: "Review", project: "Review", projectId: "review", path: root, branch: null, hostId: "local" });
    const call = vi.fn(async (method: string, input: unknown) => {
      if (method === "workspace.list") {
        if (refuseLookup) throw new Error("Host refused workspace lookup.");
        return { workspaces };
      }
      if (method !== "editor.open") throw new Error(`Unexpected host operation: ${method}`);
      const { path } = input as { path: string };
      if (refused.some((file) => file === path)) throw new Error(`Host refused ${path}.`);
      return {};
    });
    const adapter = new OrcaAdapter({ ...worker, host: { ...worker.host, call: async <T,>(method: string, params?: unknown) => await call(method, params) as T } });
    const { api } = factoryApi(store, adapter);
    expect(OWNER_ACTION_NAMES).not.toContain("openWorktree");
    expect(typeof api.openWorktree).toBe("function");
    expect(await api.openWorktree({ workspaceId: id, path: root })).toEqual(result);
    expect(call.mock.calls).toEqual([
      ...(id ? [] : [["workspace.list", {}]]),
      ...files.map((path) => ["editor.open", { workspaceId: "ws-review", path }]),
    ]);
  });
});

it("opens an existing canonical report link without changing either copy or the custom ignore file", async () => {
  const session = lead("team");
  const run = createRun({ id: "RREPORT", leadAgentId: session.terminalId, workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
  const name = `${run.id}.team-run.json`;
  const relative = `.conductor/runs/${name}`;
  const legacy = join(root, ".agents", "runs", name);
  const ignore = join(root, ".conductor", ".gitignore");
  const ignoreContents = "# Custom rules\nprivate/\nruns/\n";
  const file = join(root, relative);
  const original = Buffer.from(`{ "agentTeamRun": "${run.id}", "note": "Original Ensemble report link" }\r\n`);
  const host = vi.spyOn(worker.host, "call");
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([]);
  try {
    await store.setLead(session);
    await store.create(run);
    mkdirSync(dirname(file), { recursive: true });
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, original);
    writeFileSync(ignore, ignoreContents);
    writeFileSync(file, original);
    const { api } = factoryApi();
    expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
    expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w", path: relative });
    expect(readFileSync(file)).toEqual(original);
    expect(readFileSync(legacy)).toEqual(original);
    expect(readFileSync(ignore, "utf8")).toBe(ignoreContents);
  } finally {
    host.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("factory read API", () => {
  const at = "2026-12-08T18:00:00Z";

  it("lists matching items before limiting, counts distinct runs, and pages seeded events", async () => {
    const { api, workItems, eventLog } = factoryApi();
    const input = { kind: "feature", source: "manual", projectPath: root } as const;
    const rand = vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValueOnce(0.75);
    const other = await workItems.create({ ...input, title: "Earlier id" }, at);
    const seeded = await workItems.create({ ...input, title: "Higher id", sourceRef: { kind: "github", id: "51", label: null, url: null } }, at);
    await workItems.create({ ...input, kind: "bug", title: "Excluded", projectPath: "/other" }, "2026-12-08T20:00:00Z");
    rand.mockRestore();
    await workItems.setStage(seeded.id, { workstream: "Delivery", stage: "Plan", runId: "R11111111" }, at);
    const staged = await workItems.setStage(seeded.id, { workstream: "Delivery", stage: "Build", runId: "R11111111" }, "2026-12-08T19:00:00+01:00");
    expect((await api.items()).map((item) => item.title)).toEqual(["Excluded", "Higher id", "Earlier id"]);
    expect(await api.items({ kind: "feature", status: "working", projectPath: root, limit: 1 })).toEqual([{
      id: seeded.id, label: "#51", title: "Higher id", kind: "feature", status: "working", currentStage: "Build", projectName: null, runCount: 1, updatedAt: staged.updatedAt,
      projectId: null, workspaceId: null, labels: [], goesTo: null, flow: null,
    }]);
    expect(await api.item({ id: seeded.id })).toEqual({ ...staged, runCount: 1, currentStage: "Build" });
    expect(await api.item({ id: "WFFFFFFFF" })).toBeNull();
    const first = await eventLog.append({ kind: "team", action: "stage-started", text: "Planning", itemId: other.id, actor: "lead" }, at);
    const next = await eventLog.append({ kind: "team", action: "stage-started", text: "Building", meta: "Ready", itemId: seeded.id, runId: "R11111111", actor: "lead" }, at);
    expect(await api.events({ limit: 1 })).toEqual({ events: [next], nextBefore: next.id });
    expect(await api.events({ before: next.id })).toEqual({ events: [first], nextBefore: null });
  });

  it("filters focused factory feeds before paging and includes legacy rows only in aggregate", async () => {
    const { api, workItems, eventLog } = factoryApi();
    const base = { kind: "conductor", action: "routed", text: "Queued", actor: "conductor" } as const;
    const emit = (projectId: string | null, seconds: string) => eventLog.append({ ...base, projectId }, `2026-12-08T18:00:${seconds}Z`);
    const old = await emit("project-a", "00");
    const visible = await emit("project-a", "01");
    const legacy = await emit(null, "02");
    const hidden = await emit("project-b", "03");
    const newest = await emit("project-a", "04");
    const scope = { projectId: "project-a" };
    const first = await api.events({ scope, limit: 1 });
    expect(first).toEqual({ events: [newest], nextBefore: newest.id });
    expect(await api.events({ scope, before: first.nextBefore!, since: visible.at })).toEqual({ events: [visible], nextBefore: null });
    expect(await api.events({ scope: { allProjects: true } })).toEqual({ events: [newest, hidden, legacy, visible, old], nextBefore: null });
    await expect(api.events({ scope: {} as never })).rejects.toThrow(/scope/);
    await expect(api.events({ scope: { projectId: "project-a", allProjects: true } as never })).rejects.toThrow(/scope/);
    const draft = { kind: "feature", source: "manual", projectPath: root } as const;
    const item = await workItems.create({ ...draft, title: "Focus", projectId: "project-a" }, at);
    await workItems.create({ ...draft, title: "Other", projectId: "project-b" }, at);
    await workItems.create({ ...draft, title: "Legacy" }, at);
    expect((await api.items({ projectId: "project-a" })).map((entry) => entry.id)).toEqual([item.id]);
  });

  it("loads a legacy run with a null item link and projects the live link both ways", async () => {
    const run = createRun({ id: "R0000CAFE", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Legacy", now: at });
    await store.create(run);
    expect(JSON.parse(readFileSync(join(root, ".data", "runs", `${run.id}.json`), "utf8"))).not.toHaveProperty("itemId");
    const fresh = new Store(join(root, ".data"));
    await fresh.load();
    const { api } = factoryApi(fresh);
    expect(fresh.get(run.id)?.itemId).toBeNull();
    expect(await api.runDetail({ runId: run.id })).toMatchObject({ itemId: null });
    await fresh.mutate(run.id, (live) => ({ ...live, itemId: "WABCDEF01" }));
    expect(await api.runDetail({ runId: run.id })).toMatchObject({ itemId: "WABCDEF01" });
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([expect.objectContaining({ itemId: "WABCDEF01" })]);
  });

  it("rejects malformed filters", async () => {
    const { api } = factoryApi();
    for (const limit of [1.5, "10", 0, 201]) {
      await expect(api.items({ limit: limit as number })).rejects.toThrow(/limit/);
      await expect(api.events({ limit: limit as number })).rejects.toThrow(/limit/);
    }
    await expect(api.items({ status: "idle" as never })).rejects.toThrow(/status/);
    await expect(api.items({ kind: "epic" as never })).rejects.toThrow(/kind/);
    await expect(api.items({ projectPath: 10 as never })).rejects.toThrow(/projectPath/);
    await expect(api.item({ id: "../W00000000" })).rejects.toThrow(/id/);
    await expect(api.events({ itemId: 10 as never })).rejects.toThrow(/itemId/);
    await expect(api.events({ runId: 10 as never })).rejects.toThrow(/runId/);
    await expect(api.events({ kind: "team" as never })).rejects.toThrow(/kind/);
    await expect(api.events({ kind: ["invalid"] as never })).rejects.toThrow(/kind/);
    await expect(api.events({ before: "2026-12-nope" })).rejects.toThrow(/before/);
  });
});

describe("the runs list across leads", () => {
  const runId = (index: number): string => `R${index.toString(16).padStart(8, "0").toUpperCase()}`;

  it("lists the runs of every lead, including an ended lead and archived runs, and keeps leadRuns per lead", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    const other = { ...lead("team"), terminalId: "lead2", path: join(root, "other"), projectName: "other" };
    await store.setLead(lead("team"));
    await store.setLead(other);
    await store.patchLead("lead2", { endedAt: "2026-12-01T00:05:00.000Z" });

    const live = createRun({ id: runId(1), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Live A", now: at });
    const endedLeadRun = createRun({ id: runId(2), leadAgentId: "lead2", workspaceId: "w", mode: "delegation", title: "Ended lead", now: at });
    const archived = endRun(createRun({ id: runId(3), leadAgentId: "lead2", workspaceId: "w", mode: "team", title: "Archived", now: "2026-11-01T00:00:00.000Z" }), { endReason: "lead-closed", now: "2026-11-02T00:00:00.000Z" });
    for (const run of [live, endedLeadRun, archived]) await store.create(run);
    await store.archiveRun(archived.id);

    const { api } = factoryApi();
    const page = await api.runs({ scope: "all" });

    expect(page.entries.map((entry) => entry.id)).toEqual([runId(2), runId(1), runId(3)]);
    expect(page.entries.map((entry) => [entry.id, entry.leadAgentId, entry.archived])).toEqual([
      [runId(2), "lead2", false],
      [runId(1), "lead1", false],
      [runId(3), "lead2", true],
    ]);
    expect(page.entries[0]).toMatchObject({ mode: "delegation", projectName: "other" });
    expect(page.entries[2]).toMatchObject({ status: "closed", archived: true, team: "notes" });
    expect(page.total).toBe(3);

    const onlyLead1 = await api.leadRuns({ terminalId: "lead1" });
    expect(onlyLead1.map((entry) => entry.id)).toEqual([runId(1)]);
    const onlyLead2 = await api.leadRuns({ terminalId: "lead2" });
    expect(onlyLead2.map((entry) => entry.id)).toEqual([runId(2)]);
  });

  it("filters api.runs the same way the list does", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    await store.setLead(lead("team"));
    const active = createRun({ id: runId(1), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Active", now: at });
    const closed = endRun(createRun({ id: runId(2), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Closed", now: at }), { endReason: "lead-closed", now: at });
    await store.create(active);
    await store.create(closed);

    const { api } = factoryApi();

    expect((await api.runs({ status: "active" })).entries.map((entry) => entry.id)).toEqual([runId(1)]);
    expect((await api.runs({ status: "closed" })).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    await expect(api.runs({ scope: "x" as never })).rejects.toThrow('Unknown scope "x": use live, archived or all.');
  });
});

describe("agent-team for terminals outside a team", () => {
  it("refuses, and says how to start a team", async () => {
    const reply = await shim("term_x", "status");
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("@team");
  });
});

describe("delegation through agent-team", () => {
  it("starts members on their own agents and models, takes their reports, and gives them to the lead", async () => {
    await store.setLead(lead("delegation"));
    const status = await shim("lead1", "status");
    expect(status.isError).toBe(false);
    expect(status.text).toContain("You are the lead of an agent team in Orca");
    expect((await shim("lead1", "status")).text).not.toContain("You are the lead of an agent team in Orca");

    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }, { role: "checker", task: "Write checks/a.check" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(fake.launched.map((entry) => [entry.agent, entry.model])).toEqual([["claude", "haiku"], ["codex", "gpt-5.5"]]);
    // Each launch carries the marker the launch hook ties to its terminal; codex gets its standing instructions inline.
    expect(fake.launched.map((entry) => entry.prompt)).toEqual([
      expect.stringMatching(/^\[conductor:L[0-9A-F]{8}\]/),
      expect.stringMatching(/^\[conductor:L[0-9A-F]{8}\]/),
    ]);
    expect(fake.launched[1]!.prompt).toContain('You are the "checker" member');
    expect(store.members().map((member) => member.role).sort()).toEqual(["checker", "writer"]);

    const [writer, checker] = fake.launched.map((entry) => entry.terminalId) as [string, string];
    expect((await shim(writer, "report", { result: "Wrote notes/a.txt" })).isError).toBe(false);
    // Plain words, as the CLI sends them.
    expect((await shim(checker, "report", { text: "Wrote checks/a.check", message: "Wrote checks/a.check", result: "Wrote checks/a.check" })).isError).toBe(false);
    const run = store.leadRun("lead1", false)!;
    // Members are named after their roles.
    expect(run.members.map((member) => [member.title, member.state, member.result])).toEqual([["writer", "done", "Wrote notes/a.txt"], ["checker", "done", "Wrote checks/a.check"]]);

    const waited = await shim("lead1", "wait", { timeoutSeconds: 5 });
    expect(waited.text).toContain("Every member has finished");
    expect(waited.text).toContain("Wrote checks/a.check");
    const flow = store.get(run.id)!.events.map((event) => `${event.component}:${event.action}`);
    expect(flow).toEqual(expect.arrayContaining(["split:split", "split:assign", "contexts:start", "reports:report", "reports:collect"]));
  });

  it("starts a member whose team asks for a chat as a chat, without the launch marker", async () => {
    const chatted = checkTeam({
      version: 1,
      name: "chat",
      mode: "delegation",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      roles: [{ name: "writer", agent: "codex", model: "gpt-5.5", surface: "chat", folders: ["notes"], instructions: "Writes notes." }],
    });
    if (!chatted.ok) throw new Error(chatted.errors.join("\n"));
    await store.setLead({ ...lead("delegation"), team: chatted.team });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    const launch = fake.launched[0]!;
    expect(launch.surface).toBe("chat");
    expect(launch.prompt).not.toMatch(/\[(?:conductor|ensemble):L[0-9A-F]{8}\]/);
    expect(launch.prompt).toContain("'/plugins/conductor/bin/agent-team' status");
    expect(delegated.text).toContain("- writer (codex/gpt-5.5): started");
    expect(store.member(launch.terminalId)?.surface).toBe("chat");
    expect(launch.prompt).toContain("Write notes/a.txt");
  });

  it("starts a pi member in a terminal even when its team asks for a chat, with the provider/id model", async () => {
    const piTeam = checkTeam({
      version: 1,
      name: "pi",
      mode: "delegation",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      roles: [{ name: "writer", agent: "pi", model: "qwen-max", surface: "chat", folders: ["notes"], instructions: "Writes notes." }],
    });
    if (!piTeam.ok) throw new Error(piTeam.errors.join("\n"));
    await store.setLead({ ...lead("delegation"), team: piTeam.team });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    const launch = fake.launched[0]!;
    // pi's chat starts and does nothing: always a terminal.
    expect(launch.surface).toBe("terminal");
    expect(LAUNCH_MARKER.test(launch.prompt)).toBe(true);
    // Orca gets the provider/id model; the bare team model was completed from the host's list.
    expect(launch.model).toBe("fluxcode-国模/qwen-max");
  });

  it("refuses delegation in a session set to none, and locks an auto session to its first run's mode", async () => {
    await store.setLead({ ...lead("none") });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "x" }] })).isError).toBe(true);
    await store.setLead({ ...lead("auto") });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "x" }] })).isError).toBe(false);
    expect(store.lead("lead1")!.locked).toBe("delegation");
  });

  it("explains a bad input with the command's fields", async () => {
    await store.setLead(lead("delegation"));
    const reply = await shim("lead1", "delegate", { tasks: [] });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("tasks");
    expect((await shim("lead1", "help", { command: "delegate" })).text).toContain("tasks: object[]");
    expect((await shim("lead1", "nope")).text).toContain("Unknown command");
  });
});

const pooled = (mode: Team["mode"]): Team => {
  const checked = checkTeam({
    version: 1,
    name: "pool",
    mode,
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    sessions: { lazyStart: false },
    roles: [],
    candidates: [
      { name: "fast", agent: "claude", model: "haiku", surface: "terminal", notes: "Good at small edits." },
      { name: "gpt-5.5", agent: "codex", model: "gpt-5.5", surface: "terminal", notes: "Good at tests." },
    ],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

describe("work for candidates", () => {
  it("goes under a job name: the role is formed on the candidate and its member is named after it", async () => {
    await store.setLead({ ...lead("delegation"), team: pooled("delegation") });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "gpt-5.5", task: "Write checks/a.check" }], title: "Checks" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).toContain("- tester (codex/gpt-5.5): started");
    expect(fake.launched.map((entry) => [entry.agent, entry.model])).toEqual([["codex", "gpt-5.5"]]);
    expect(store.sessionRoles("lead1")).toMatchObject([{ name: "tester", candidate: "gpt-5.5", agent: "codex", model: "gpt-5.5", folders: [], instructions: "Good at tests." }]);
    const run = store.leadRun("lead1", false)!;
    expect(run.members.map((member) => [member.role, member.title])).toEqual([["tester", "tester"]]);
    // Later work for the job uses the role alone.
    await shim(fake.launched[0]!.terminalId, "report", { result: "Wrote checks/a.check" });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", task: "Write checks/b.check" }] })).isError).toBe(false);
  });

  it("refuses a candidate's own name as the role, and a formed role on another candidate", async () => {
    await store.setLead({ ...lead("delegation"), team: pooled("delegation") });
    const bare = await shim("lead1", "delegate", { tasks: [{ role: "gpt-5.5", task: "Write checks/a.check" }] });
    expect(bare.isError).toBe(true);
    expect(bare.text).toContain('gpt-5.5 is a candidate, not a job. Name the job in role (such as api, tester or docs) and the candidate in candidate: {"role": "tester", "candidate": "gpt-5.5"}.');
    expect((await shim("lead1", "delegate", { tasks: [{ role: "fast", candidate: "gpt-5.5", task: "x" }] })).text).toContain("fast is a candidate, not a job");
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "slow", task: "x" }] })).text).toContain('There is no candidate "slow"');
    expect(fake.launched).toEqual([]);
    expect(store.sessionRoles("lead1")).toEqual([]);
    await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "gpt-5.5", task: "x" }] });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "fast", task: "y" }] })).text).toContain("tester runs on gpt-5.5");
  });

  it("forms the roles a brief names with candidates when it is recorded", async () => {
    await store.setLead({ ...lead("team"), team: pooled("team") });
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Todo", goal: "A todo list", requirements: ["three items"], acceptance: ["three lines"] },
      tasks: [{ title: "Write the list", role: "writer", candidate: "fast" }, { title: "Write the checks", role: "tester", candidate: "gpt-5.5", after: [1] }],
    });
    expect(recorded.isError).toBe(false);
    expect(store.sessionRoles("lead1").map((role) => [role.name, role.candidate])).toEqual([["writer", "fast"], ["tester", "gpt-5.5"]]);
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    expect((await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" })).isError).toBe(false);
    expect(store.leadRun("lead1", true)!.members.map((member) => member.title).sort()).toEqual(["tester", "writer"]);
    const refused = await shim("lead1", "brief", { brief: { title: "Again", goal: "g", requirements: ["r"], acceptance: ["a"] }, tasks: [{ title: "t", role: "fast" }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("fast is a candidate, not a job");
  });
});

describe("agent-team help", () => {
  it("lists the fields of a command's tasks with what they take", async () => {
    await store.setLead(lead("team"));
    const help = (await shim("lead1", "help", { command: "brief" })).text;
    expect(help).toContain("  tasks?: object[]");
    expect(help).toMatch(/\n      after\?: \(integer \| string\)\[\]  Earlier tasks in this list it waits for: by position \(1 is the first task\) or by id \(the first task becomes T1\)/);
    expect((await shim("lead1", "help", { command: "tasks" })).text).toContain("a bare 2 is T2");
  });
});

describe("team mode through agent-team", () => {
  it("needs a brief and the user's confirmation, then fills the board and starts the roles", async () => {
    await store.setLead(lead("team"));
    expect((await shim("lead1", "kickoff", { userConfirmation: "yes" })).text).toContain("No brief is recorded");
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Todo", goal: "A todo list", requirements: ["three items"], acceptance: ["three lines"] },
      tasks: [{ title: "Write the list", role: "writer", files: ["notes/todo.txt"] }, { title: "Write the checks", role: "checker", after: [1] }],
    });
    expect(recorded.isError).toBe(false);
    // Confirmation that isn't the user's: refused.
    expect((await shim("lead1", "kickoff", { userConfirmation: "go ahead" })).isError).toBe(true);
    // The user pressed Confirm in the panel.
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    const started = await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" });
    expect(started.isError).toBe(false);
    const run = store.leadRun("lead1", true)!;
    expect(run.mode).toBe("team");
    expect(run.tasks.map((task) => [task.id, task.role, task.state])).toEqual([["T1", "writer", "todo"], ["T2", "checker", "todo"]]);
    expect(run.posts[0]).toMatchObject({ author: "lead", kind: "brief" });

    const writer = fake.launched.find((entry) => entry.prompt.includes('You are "writer"'))!.terminalId;
    const claimed = await shim(writer, "task", { action: "claim" });
    expect(claimed.text).toContain("T1 is yours");
    expect((await shim(writer, "task", { action: "done", id: "T1", result: "wrote three lines" })).text).toContain("T1 is done");
    const posted = await shim(writer, "post", { kind: "question", text: "Which format?", to: ["lead"] });
    expect(posted.isError).toBe(false);
    // The lead hears it in its next command.
    expect((await shim("lead1", "board")).text).toContain("Which format?");
    expect(store.get(run.id)!.tasks.find((task) => task.id === "T1")!.state).toBe("done");
    // One task in full, for the lead and for members.
    expect((await shim("lead1", "board", { task: "t1" })).text).toMatch(/^T1 \[done\] Write the list\n.*\nResult:\n  wrote three lines/);
    expect((await shim(writer, "read", { task: "T1" })).text).toContain("Result:\n  wrote three lines");
    expect((await shim(writer, "task", { action: "show", id: "T1" })).text).toContain("Result:\n  wrote three lines");
    expect((await shim(writer, "task", { action: "show" })).isError).toBe(true);
    expect((await shim("lead1", "board", { task: "T9" })).text).toContain("There is no task T9. Tasks: T1, T2.");
  });
});

describe("tabs of a team run", () => {
  const tabTeam = (sessions?: Team["sessions"]): Team => {
    const checked = checkTeam({
      version: 1,
      name: "tabs",
      mode: "team",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      ...(sessions ? { sessions } : {}),
      roles: [
        { name: "builder", agent: "omp", model: "m1", effort: "high", folders: ["src"], instructions: "Builds the code.", surface: "terminal" },
        { name: "docs", agent: "omp", model: "m1", effort: "high", folders: ["README.md"], instructions: "Writes the docs.", surface: "terminal" },
        { name: "reviewer", agent: "antigravity", folders: [], instructions: "Reviews.", surface: "terminal" },
      ],
    });
    if (!checked.ok) throw new Error(checked.errors.join("\n"));
    return checked.team;
  };
  const kickoff = async (team: Team) => {
    await store.setLead({ ...lead("team"), team });
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Tabs", goal: "g", requirements: ["r"], acceptance: ["a"] },
      tasks: [{ title: "Build it", role: "builder" }, { title: "Document it", role: "docs", after: [1] }, { title: "Review it", role: "reviewer", after: [2] }],
    });
    expect(recorded.isError).toBe(false);
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    expect((await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" })).isError).toBe(false);
    return store.leadRun("lead1", true)!;
  };

  it("opens one tab for roles on the same agent, model and effort, and only the roles with a ready task", async () => {
    const run = await kickoff(tabTeam());
    expect(run.tabs).toEqual({ docs: "builder" });
    // The reviewer's task waits for the docs: no tab for it yet, and none for docs, which builder covers.
    expect(fake.launched.filter((entry) => entry.agent !== "claude").map((entry) => entry.agent)).toEqual(["omp"]);
    const builder = fake.launched.find((entry) => entry.prompt.includes('You are "builder"'))!;
    expect(builder.prompt).toContain("You also cover docs");
    expect(run.members.map((member) => member.role)).toEqual(["builder"]);

    // The builder takes its own task, then the docs task, in the same tab.
    expect((await shim(builder.terminalId, "task", { action: "claim" })).text).toContain("T1 is yours");
    await shim(builder.terminalId, "task", { action: "done", id: "T1", result: "built" });
    expect((await shim(builder.terminalId, "task", { action: "claim" })).text).toContain("T2 is yours");
    expect(store.get(run.id)!.tasks.find((task) => task.id === "T2")!.ownerTitle).toBe("builder");
    await shim(builder.terminalId, "task", { action: "done", id: "T2", result: "documented" });
    // The reviewer opens once its task is ready.
    await vi.waitFor(() => expect(fake.launched.some((entry) => entry.agent === "antigravity")).toBe(true));
    expect(store.get(run.id)!.members.map((member) => member.role)).toEqual(["builder", "reviewer"]);
  });

  it("gives the member the notes and folders of the roles it covers", async () => {
    await kickoff(tabTeam());
    const builder = fake.launched.find((entry) => entry.prompt.includes('You are "builder"'))!;
    expect(builder.prompt).toContain("Builds the code.");
    expect(builder.prompt).toContain("When a task names the docs role, act as that role. Writes the docs.");
    expect(builder.prompt).toContain("src, README.md");
  });

  it("keeps a tab per role and opens every role at kickoff when the team turns both off", async () => {
    const run = await kickoff(tabTeam({ shareTabs: false, lazyStart: false }));
    expect(run.tabs).toBeUndefined();
    expect(fake.launched.filter((entry) => entry.agent !== "claude").map((entry) => entry.agent).sort()).toEqual(["antigravity", "omp", "omp"]);
    expect(run.members.map((member) => member.role).sort()).toEqual(["builder", "docs", "reviewer"]);
  });
});

describe("Orca status", () => {
  it("doesn't end a member's turn on the idle status it reports while starting", async () => {
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "checker", task: "Write checks/a.check" }] });
    const checker = fake.launched[0]!.terminalId;
    fake.idle(checker);
    await onAgentStatus({ terminalId: checker, state: "done" });
    expect(store.leadRun("lead1", true)!.members[0]!.state).toBe("working");
  });
});

describe("members that ride Orca's orchestration", () => {
  let on: OrchestratingOrca;
  let runs = 0;
  /**
   * A team run with one terminal member, dispatched a minute ago: its last round and no work left, so finishing the
   * member needs no next round.
   */
  const memberRun = async (terminalId: string, dispatchId?: string, surface: "chat" | "terminal" = "terminal"): Promise<Run> => {
    await store.setLead(lead("team"));
    const at = new Date(Date.now() - 60_000).toISOString();
    runs += 1;
    const run = await store.create({ ...createRun({ id: `run_probe${runs}`, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "t", rounds: 1, now: at }), members: [] });
    await store.setMember({ terminalId, leadTerminalId: "lead1", role: "writer", agent: "claude", surface, title: "writer#1", createdAt: at, ...(dispatchId ? { dispatchId } : {}) });
    return store.mutate(run.id, (current) => upsertMember(current, { role: "writer", agentId: terminalId, title: "writer#1", task: "" }, at));
  };

  beforeEach(async () => {
    on = new OrchestratingOrca();
    resetOrchestrationSupport();
    root = mkdtempSync(join(tmpdir(), "oat-"));
    store = new Store(join(root, ".data"));
    await store.load();
    initCollaboration(on, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetOrchestrationSupport();
  });

  it("judges a member's end of turn by its dispatch, not by the agent's screen", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d1", "ctx_live");
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_live", taskId: "task_1", runId: "run_1", state: "running", activity: "working" });
    on.idle("term_d1");
    // The plugin's own reading would end the turn here: the agent went idle after work.
    await onAgentStatus({ terminalId: "term_d1", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration worker-show" && args.join(" ").includes("ctx_live"))).toBe(true);

    // The dispatch's outcome is the member's, not the plugin's guess from the screen.
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_live", taskId: "task_1", runId: "run_1", state: "failed", activity: "idle" });
    await onAgentStatus({ terminalId: "term_d1", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("failed");
  });

  it("finishes a member as completed when the dispatch says it settled", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d2", "ctx_done");
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_done", taskId: "task_2", runId: "run_1", state: "succeeded", activity: "idle" });
    on.idle("term_d2");
    await onAgentStatus({ terminalId: "term_d2", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("done");
  });

  it("falls through to the plugin's own reading when the dispatch can't be read", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d3", "ctx_gone");
    on.responses.set("orchestration worker-show", null);
    on.idle("term_d3");
    await onAgentStatus({ terminalId: "term_d3", state: "done" });
    // The same reading as without orchestration: idle while starting is not the end of a turn.
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
  });

  it("stops each member's worker before the plugin closes its terminal", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d4", "ctx_stop");
    const closed = vi.spyOn(on, "closeTerminal");
    on.idle("term_d4");
    // Both members finished: a run with one still working can't be closed.
    await store.mutate(run.id, (current) => finishMember(current, "term_d4", "completed", "done", new Date().toISOString()));
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain("Stopped 1 member worker");
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration worker-stop" && args.join(" ").includes("ctx_stop"))).toBe(true);
    expect(closed).toHaveBeenCalledWith("term_d4");
    expect(store.get(run.id)!.status).toBe("closed");
  });

  it("types into a terminal member rather than sending to its dispatch", async () => {
    const run = await memberRun("term_d6", "ctx_typed");
    on.idle("term_d6");
    await shim("lead1", "send", { agentId: "term_d6", message: "Check the header again." });
    // Verified: a dispatch send reaches a terminal worker only as a new follow-up task, never as a message.
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration send")).toBe(false);
    expect(on.sent.map((entry) => entry.terminalId)).toContain("term_d6");
    // The dispatch the plugin sent work past no longer tells the member's turn: its state can't end it.
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_typed", taskId: "task_6", runId: "run_1", state: "succeeded", activity: "idle" });
    on.idle("term_d6");
    await onAgentStatus({ terminalId: "term_d6", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
  });

  it("closes the run as before when Orca has no orchestration", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d7", "ctx_none");
    const older = new PlainOrca();
    // Detection is one probe per plugin run: settle it before anything asks whether orchestration is on.
    initCollaboration(older, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
    expect(await detectOrchestration(older)).toBe(false);
    const closed = vi.spyOn(older, "closeTerminal");
    await store.mutate(run.id, (current) => finishMember(current, "term_d7", "completed", "done", new Date().toISOString()));
    older.idle("term_d7");
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("Stopped");
    expect(closed).toHaveBeenCalledWith("term_d7");
    expect(store.get(run.id)!.status).toBe("closed");
  });

  /** Orca makes one Run when asked, records every task, and dispatches each: tasks `task_w1`…, dispatches `ctx_w1`…. */
  const takeWorkers = () => {
    let tasks = 0;
    let dispatches = 0;
    on.responses.set("orchestration run-create", { runId: "run_orca1" });
    on.responses.set("orchestration task-create", () => ({ taskId: `task_w${++tasks}` }));
    on.responses.set("orchestration dispatch", () => ({ dispatch: { id: `ctx_w${++dispatches}` } }));
  };

  it("attaches every member to the team run's one Orca Run as a worker, and keeps its dispatch", async () => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }, { role: "checker", task: "Write checks/a.check" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).not.toContain("did not take this member");
    const [writer, checker] = on.launched.map((entry) => entry.terminalId) as [string, string];
    const run = store.leadRun("lead1", true)!;

    // One Run for the team run, made on the lead's behalf; the team run and each member remember it.
    expect(on.callsOf("orchestration run-create")).toEqual([["orchestration", "run-create", "--objective", `${run.id} Docs`, "--from", "lead1"]]);
    expect(run.orcaRunId).toBe("run_orca1");
    expect(store.member(writer)).toMatchObject({ dispatchId: "ctx_w1", orcaTaskId: "task_w1", orcaRunId: "run_orca1" });
    expect(store.member(checker)).toMatchObject({ dispatchId: "ctx_w2", orcaTaskId: "task_w2", orcaRunId: "run_orca1" });

    // Each member's task is recorded in the Run and dispatched to the member's own terminal (its surface and model stay
    // the plugin's launch) without --inject: the task is already in the launch prompt, and Orca types nothing more.
    const created = on.callsOf("orchestration task-create");
    expect(created).toHaveLength(2);
    expect(created[0]).toEqual(["orchestration", "task-create", "--spec", expect.any(String), "--task-title", store.member(writer)!.title, "--run", "run_orca1", "--from", "lead1"]);
    const spec = created[0]![created[0]!.indexOf("--spec") + 1]!;
    expect(spec).toContain("Writes notes.");
    expect(spec).not.toContain("Write notes/a.txt");
    const dispatched = on.callsOf("orchestration dispatch");
    expect(dispatched[0]).toEqual(["orchestration", "dispatch", "--task", "task_w1", "--to", writer, "--run", "run_orca1", "--from", "lead1"]);
    expect(dispatched[1]).toEqual(expect.arrayContaining(["--to", checker]));
    expect(dispatched.flat()).not.toContain("--inject");
  });

  it("sends a reporting member's worker_done from its own shell, so Orca settles its dispatch", async () => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)).toMatchObject({ dispatchId: "ctx_w1", orcaTaskId: "task_w1" });
    const execs: string[][] = [];
    const caller = { handle: writer, exec: async (args: string[]) => (execs.push(args), {}) };
    const reply = await handleShim({ command: "report", input: { result: "Wrote notes/a.txt" }, terminalId: writer, workspaceId: "w", userDataPath: null, cwd: root, protocol: 2 }, caller as never);
    expect(reply.isError).toBe(false);
    expect(execs).toEqual([["orchestration", "send", "--type", "worker_done", "--task-id", "task_w1", "--dispatch-id", "ctx_w1", "--outcome", "succeeded", "--subject", store.member(writer)!.title, "--body", "Wrote notes/a.txt"]]);
    // Settled by Orca: nothing left for the plugin to abandon.
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.leadRun("lead1", false)!.members[0]!.state).toBe("done");
  });

  it("keeps the plugin's own dispatch for a member Orca won't take, and says so", async () => {
    on.responses.set("orchestration run-create", { runId: "run_orca2" });
    on.responses.set("orchestration worker-start", (args: string[]) => {
      if (args.includes("--help")) return {};
      throw new Error("worker-start: terminal is not an agent");
    });
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).toContain("writer: Orca's orchestration did not take this member; the plugin dispatches it itself.");
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.leadRun("lead1", true)!.members[0]!.state).toBe("working");
  });

  it.each([
    { state: "succeeded", member: "done", task: "done", result: "" },
    { state: "failed", member: "failed", task: "dropped", result: "failed:" },
    { state: "stopped", member: "done", task: "dropped", result: "canceled:" },
  ])("finishes a delegated member whose dispatch $state as $member, its task $task", async ({ state, member, task, result }) => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBe("ctx_w1");
    // A minute on, so the end of turn is well past the task's dispatch.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_w1", taskId: "task_w1", runId: "run_orca1", state, activity: "idle" });
    on.idle(writer);
    // An idle lead takes the plugin's notice at once, rather than after its retries.
    on.idle("lead1");
    await onAgentStatus({ terminalId: writer, state: "done" });
    expect(on.callsOf("orchestration worker-show").at(-1)).toEqual(["orchestration", "worker-show", "--dispatch", "ctx_w1"]);
    const run = store.leadRun("lead1", false)!;
    expect(run.members[0]!.state).toBe(member);
    const board = run.tasks.find((entry) => entry.owner === writer)!;
    expect(board.state).toBe(task);
    if (result) expect(board.result?.startsWith(result)).toBe(true);
  });

  it("sends a chat member's message through its dispatch, and follows the follow-up dispatch Orca makes", async () => {
    expect(await detectOrchestration(on)).toBe(true);
    const run = await memberRun("term_c1", "ctx_chat", "chat");
    on.responses.set("orchestration send", { delivery: "follow_up", followUpOf: "ctx_chat", dispatchId: "ctx_chat2", taskId: "task_c2", state: "ready" });
    on.idle("term_c1");
    const reply = await shim("lead1", "send", { agentId: "term_c1", message: "Check the header again." });
    expect(reply.isError).toBe(false);
    expect(on.callsOf("orchestration send")).toEqual([
      ["orchestration", "send", "--from", "lead1", "--to", "dispatch:ctx_chat", "--subject", "Conductor", "--body", expect.stringContaining("Check the header again.")],
    ]);
    // Nothing typed into the chat: the message went through Orca.
    expect(on.sent.filter((entry) => entry.terminalId === "term_c1")).toEqual([]);
    expect(store.member("term_c1")?.dispatchId).toBe("ctx_chat2");

    // The follow-up is the dispatch that now tells the member's turn; the settled parent no longer does.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    on.responses.set("orchestration worker-show", (args: string[]) => ({ dispatchId: args[3], taskId: "task_c", runId: "run_1", state: args[3] === "ctx_chat2" ? "succeeded" : "running", activity: "idle" }));
    on.idle("term_c1");
    on.idle("lead1");
    await onAgentStatus({ terminalId: "term_c1", state: "done" });
    expect(on.callsOf("orchestration worker-show").at(-1)).toEqual(["orchestration", "worker-show", "--dispatch", "ctx_chat2"]);
    expect(store.get(run.id)!.members[0]!.state).toBe("done");
  });

  it("runs a delegation end to end when every orca CLI call rejects", async () => {
    const offline = new OfflineOrca();
    initCollaboration(offline, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
    expect(await detectOrchestration(offline)).toBe(false);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).not.toContain("orchestration");
    const writer = offline.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.member(writer)?.orcaRunId).toBeUndefined();
    expect(store.leadRun("lead1", true)!.orcaRunId ?? null).toBeNull();
    // The support probe is the only orchestration call: no Run, no worker, no send was tried.
    expect(offline.calls.filter((args) => args[0] === "orchestration" && !args.includes("--help"))).toEqual([]);

    offline.idle("lead1");
    expect((await shim(writer, "report", { result: "Wrote notes/a.txt" })).isError).toBe(false);
    // A follow-up is typed into the idle member by the plugin.
    offline.idle(writer);
    expect((await shim("lead1", "send", { agentId: writer, message: "Add a title line." })).isError).toBe(false);
    expect(offline.sent.filter((entry) => entry.terminalId === writer).at(-1)?.text).toContain("Add a title line.");
    offline.idle("lead1");
    expect((await shim(writer, "report", { result: "Added the title line" })).isError).toBe(false);
    const waited = await shim("lead1", "wait", { timeoutSeconds: 5 });
    expect(waited.text).toContain("Every member has finished");
    expect(waited.text).toContain("Added the title line");

    offline.idle(writer);
    const closed = vi.spyOn(offline, "closeTerminal");
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("Stopped");
    expect(closed).toHaveBeenCalledWith(writer);
    expect(store.leadRun("lead1", false)!.status).toBe("closed");
  });
});

describe("the launch hook", () => {
  const deps = (): HookDeps => ({ orca: worker, store, pluginRoot: "/plugins/agent-team", socket: "/tmp/s.sock", nodeBin: "/bin/node", settings: async () => ({ directive: true, defaultTeam: "" }) });

  it("quotes and splits commands as a shell does", () => {
    const words = ["claude", "--model", "haiku", "it's \"fine\"\nline two"];
    expect(shellWords(words.map(shellQuote).join(" "))).toEqual(words);
    expect(shellWords(`claude '--dangerously-skip-permissions' 'a'\\''b'`)).toEqual(["claude", "--dangerously-skip-permissions", "a'b"]);
  });

  it("puts agent-team on every agent's PATH", async () => {
    const event = await onAgentLaunch(deps(), { agent: "codex", workspaceId: "p::/repo", terminalId: "t1", command: "codex", env: {} });
    expect(event.env.PATH?.startsWith(`${join("/plugins/agent-team", "bin")}${delimiter}`)).toBe(true);
    expect(event.env.AGENT_TEAM_SOCKET).toBe("/tmp/s.sock");
  });

  it("ties a launch to its terminal, drops the marker, and gives Claude its standing instructions", async () => {
    await store.addLaunch({ id: "L0000ABCD", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t9", command: `claude '--model' 'haiku' '[conductor:L0000ABCD]\nthe task'`, env: {} });
    // A member runs with full access: delegated work never stops on a permission prompt.
    expect(shellWords(event.command)).toEqual(["claude", "--model", "haiku", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "the task"]);
    expect(store.member("t9")?.role).toBe("writer");
  });

  it("puts a member's flags before the -- that Orca ends Claude's options with, where Claude reads them as flags", async () => {
    await store.addLaunch({ id: "L0000DDDD", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t8", command: `claude '--plugin-dir' '/orca/agent-view' '--' '[conductor:L0000DDDD]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "--", "the task"]);
  });

  it("replaces Orca's Auto mode with full access before Orca's --", async () => {
    await store.addLaunch({ id: "L0000EEEE", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t4", command: `claude '--permission-mode' 'auto' '--plugin-dir' '/orca/agent-view' '--' '[conductor:L0000EEEE]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "--", "the task"]);
  });

  it("puts a new lead's standing instructions before Orca's --", async () => {
    const repo = mkdtempSync(join(tmpdir(), "oat-repo-"));
    mkdirSync(join(repo, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(repo, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: `p::${repo}`, terminalId: "t6", command: `claude '--plugin-dir' '/orca/agent-view' '--' '@team web delegation\nAdd a dark mode toggle'`, env: {} });
    const words = shellWords(event.command);
    expect(words.slice(0, 4)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt"]);
    expect(words.at(-2)).toBe("--");
    expect(words.at(-1)).toContain("Add a dark mode toggle");
  });

  it("adds pi's own model flags when the launch could not carry the model", async () => {
    await store.addLaunch({ id: "L0000BBBB", kind: "member", prompt: "the task", systemPrompt: "", member: { leadTerminalId: "lead1", role: "worker", agent: "pi", title: "worker#1" }, model: "fluxcode-国模/deepseek-v4.1-flash", effort: "high", createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "pi", workspaceId: "p::/repo", terminalId: "t7", command: `pi '[conductor:L0000BBBB]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["pi", "--model", "fluxcode-国模/deepseek-v4.1-flash", "--thinking", "high", "the task"]);
  });

  it("keeps the shell syntax of Orca's compound omp launch, so omp still gets its fresh config", async () => {
    // Orca starts omp behind a check that its fresh-session config exists, and points --config at it through the shell.
    const check = `printenv ORCA_OMP_FRESH_CONFIG >/dev/null && test -f "$ORCA_OMP_FRESH_CONFIG"`;
    const orca = (prompt: string) => `${check} || printf '%s\\n' 'Orca: fresh OMP settings are unavailable on this host.' >&2; ${check} && omp '--model' 'anthropic/claude-sonnet-5-5' --config "$ORCA_OMP_FRESH_CONFIG" ${shellQuote(prompt)}`;
    await store.addLaunch({ id: "L0000FFFF", kind: "member", prompt: "the task", systemPrompt: "", member: { leadTerminalId: "lead1", role: "api", agent: "omp", title: "api#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "omp", workspaceId: "p::/repo", terminalId: "t10", command: orca("[conductor:L0000FFFF]\nthe task"), env: {} });
    expect(event.command).toBe(orca("the task"));
    expect(store.member("t10")?.role).toBe("api");
    if (process.platform === "win32") return;
    // Run as a shell runs it: a stand-in omp prints the arguments it got.
    const dir = mkdtempSync(join(tmpdir(), "oat-omp-"));
    writeFileSync(join(dir, "omp"), `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
    chmodSync(join(dir, "omp"), 0o755);
    writeFileSync(join(dir, "fresh-session.yml"), "autoResume: false\n");
    const out = execFileSync("/bin/sh", ["-c", event.command], { env: { PATH: `${dir}:/usr/bin:/bin`, ORCA_OMP_FRESH_CONFIG: join(dir, "fresh-session.yml") }, encoding: "utf8" });
    expect(out).toBe(`--model\nanthropic/claude-sonnet-5-5\n--config\n${join(dir, "fresh-session.yml")}\nthe task\n`);
  });

  it("keeps a word's source text and splits it as a shell does", () => {
    expect(shellTokens(`omp --config "$CFG" a\\ b 'c d'`)).toEqual([
      { value: "omp", source: "omp" },
      { value: "--config", source: "--config" },
      { value: "$CFG", source: `"$CFG"` },
      { value: "a b", source: "a\\ b" },
      { value: "c d", source: "'c d'" },
    ]);
  });

  it("turns a new agent whose first prompt starts with @team into a lead", async () => {
    const repo = mkdtempSync(join(tmpdir(), "oat-repo-"));
    mkdirSync(join(repo, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(repo, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    expect(parseDirective("@team web delegation\nAdd a toggle")).toEqual({ name: "web", mode: "delegation", request: "Add a toggle" });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: `p::${repo}`, terminalId: "t5", command: `claude '@team web delegation\nAdd a dark mode toggle'`, env: {} });
    const words = shellWords(event.command);
    expect(words.at(-1)).toContain("You are the lead of the agent team");
    expect(words.at(-1)).toContain("Add a dark mode toggle");
    expect(words).toContain("--append-system-prompt");
    const session = store.lead("t5")!;
    expect(session.source).toEqual({ kind: "file", file: ".conductor/teams/web.team.json" });
    expect(session.mode).toBe("delegation");
  });

  it("resolves the named canonical team from a chat's first prompt", async () => {
    mkdirSync(join(root, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(root, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    const event = await onAgentPrompt(deps(), { agent: "claude", terminalId: "chat", prompt: "@team web delegation\nBuild a toggle", inputKind: "chat" }, async () => ({ workspaceId: "w", path: root }));
    expect(event?.prompt).toContain("Build a toggle");
    expect(store.lead("chat")).toMatchObject({ source: { kind: "file", file: ".conductor/teams/web.team.json" }, mode: "delegation" });
  });
});

describe("reading screens", () => {
  it("takes an agent's last reply without the TUI around it", () => {
    const screen = ["❯ do it", "⏺ Working on it.", "  ran 1 command", "⏺ Done: wrote notes/a.txt.", "  Checked with cat.", "✻ Baked for 3s", "────────", "❯ ", "────────", "  ⏵⏵ bypass permissions on"];
    expect(lastReplyFromScreen(screen)).toBe("Done: wrote notes/a.txt.\n  Checked with cat.");
  });

  it("finds what the user typed after the brief was shown", () => {
    const before = ["⏺ Here is the brief.", "  Please confirm."];
    const after = [...before, "❯ Confirmed, go ahead with", "  exactly that brief.", "⏺ Starting the team."];
    expect(typedAfter(after, before).map((message) => message.text)).toEqual(["Confirmed, go ahead with exactly that brief."]);
    expect(typedAfter(before, before)).toEqual([]);
  });
});

describe("team members whose turn ends before their work does", () => {
  const minuteAgo = () => new Date(Date.now() - 60_000).toISOString();
  /** A team run of two codex members, both at work for a minute; `tasks` go on its board. */
  const teamRun = async (rounds: number, tasks: { title: string; role: string }[] = []): Promise<{ runId: string; writer: string; checker: string }> => {
    await store.setLead(lead("team"));
    const at = minuteAgo();
    let run = createRun({ id: "run_turns", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "t", rounds, now: at });
    for (const [role, terminalId] of [["writer", "term_w"], ["checker", "term_c"]] as const) {
      await store.setMember({ terminalId, leadTerminalId: "lead1", role, agent: "codex", surface: "terminal", title: role, createdAt: at });
      fake.agents.set(terminalId, { terminalId, title: null, agent: "codex", state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
      run = upsertMember(run, { role, agentId: terminalId, title: role, task: "" }, at);
    }
    run = addTasks(run, tasks, "lead", at).run;
    await store.create(run);
    return { runId: run.id, writer: "term_w", checker: "term_c" };
  };
  /** The member worked, and its turn ended a moment ago. */
  const turnEnds = async (terminalId: string) => {
    await onAgentStatus({ terminalId, state: "working" });
    fake.idle(terminalId);
    await onAgentStatus({ terminalId, state: "done" });
  };
  /** Backdates a member's current work, so its next turn end counts (a codex turn needs 15 s). */
  const backdate = (runId: string, terminalId: string) => store.mutate(runId, (current) => updateMember(current, terminalId, { dispatchedAt: minuteAgo() }, new Date().toISOString()));
  const member = (runId: string, terminalId: string) => store.get(runId)!.members.find((entry) => entry.agentId === terminalId)!;

  it("reminds a member of the task it still holds, and keeps the task with it", async () => {
    const { runId, writer } = await teamRun(1, [{ title: "Write the list", role: "writer" }]);
    await store.mutate(runId, (current) => claimTask(current, writer, "T1", minuteAgo()).run);
    await turnEnds(writer);
    const run = store.get(runId)!;
    expect(run.tasks[0]).toMatchObject({ state: "doing", owner: writer });
    expect(run.posts.filter((post) => post.kind === "done")).toEqual([]);
    expect(fake.sent.at(-1)).toMatchObject({ terminalId: writer });
    expect(fake.sent.at(-1)!.text).toContain('your turn ended while you still hold T1 "Write the list"');
    expect(member(runId, writer)).toMatchObject({ state: "working", reminders: 1 });
  });

  it("gives a busy member the round's prompt once its own turn ends, instead of failing it", { timeout: 30_000 }, async () => {
    const { runId, writer, checker } = await teamRun(2);
    await turnEnds(checker);
    // A background command woke the checker again before round 2 could reach it.
    fake.busy(checker);
    await turnEnds(writer);
    expect(store.get(runId)!.round).toBe(2);
    expect(member(runId, checker)).toMatchObject({ state: "working", roundOwed: 2 });
    expect(fake.sent.filter((entry) => entry.terminalId === checker)).toEqual([]);
    await backdate(runId, checker);
    await turnEnds(checker);
    expect(fake.sent.filter((entry) => entry.terminalId === checker).map((entry) => entry.text.split("\n")[0])).toEqual(["[conductor] Team run run_turns, round 2 of 2: review."]);
    expect(member(runId, checker)).toMatchObject({ state: "working", roundOwed: 0 });
    expect(store.get(runId)!.posts.some((post) => /could not start round/.test(post.text))).toBe(false);
  });

  it("fails a member whose agent is gone when its work can't reach it", { timeout: 30_000 }, async () => {
    const { runId, writer, checker } = await teamRun(2);
    await turnEnds(checker);
    fake.gone.add(checker);
    fake.agents.delete(checker);
    await turnEnds(writer);
    expect(member(runId, checker).state).toBe("failed");
    expect(member(runId, writer).state).toBe("working");
  });
});

describe("durable member plan votes from agent-team tasks", () => {
  const runId = "R00000A01";
  const member = "vote-writer";
  const time = new Date(2026, 11, 8, 12);
  const at = time.toISOString();

  async function setup() {
    await store.setLead({ ...lead("team"), projectId: "votes" });
    fake.agents.set("lead1", { terminalId: "lead1", title: null, agent: "claude", state: "done", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    await store.setMember({ terminalId: member, leadTerminalId: "lead1", role: "writer", agent: "codex", surface: "terminal", title: "writer", createdAt: at });
    fake.agents.set(member, { terminalId: member, title: null, agent: "codex", state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    let run = createRun({ id: runId, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Test plans", planApproval: true, now: at });
    run = upsertMember(run, { role: "writer", agentId: member, title: "writer", task: "Write notes" }, at);
    run = addTasks(run, [{ title: "Write notes", role: "writer" }], "lead", at).run;
    await store.create(claimTask(run, member, "T1", at).run);
    return new EventLog(store.dir);
  }

  async function submit(text: string) {
    fake.idle("lead1");
    expect(await shim(member, "task", { action: "plan", id: "T1", text })).toMatchObject({ isError: false });
  }

  const review = (approve: boolean) => shim("lead1", "tasks", { review: [{ id: "T1", approve, ...(approve ? {} : { feedback: "Revise the plan." }) }] });

  it("recovers a vote committed before append even after the run closes, then permits archival", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(time);
      const events = await setup();
      await store.recoverPlanVotes({ appendOnce: async () => { throw new Error("event disk unavailable"); } });
      await submit("Add notes.");
      expect((await review(true)).text).toContain("activity events are pending");
      const disk = JSON.parse(readFileSync(join(store.dir, "runs", `${runId}.json`), "utf8")) as Run;
      expect(disk.tasks[0].plan).toMatchObject({ status: "approved", decidedAt: at });
      expect(disk.planVoteOutbox).toHaveLength(1);
      expect((await events.list({ runId })).events).toEqual([]);
      await store.mutate(runId, (run) => endRun(run, { endReason: "taken-over", now: at }));
      await expect(store.archiveRun(runId)).rejects.toThrow("pending plan vote events");

      const restarted = new Store(store.dir);
      await restarted.recoverPlanVotes(events);
      await restarted.archiveRun(runId);
      expect(await restarted.readArchived(runId)).toMatchObject({ endReason: "taken-over" });
      const again = new Store(store.dir);
      await again.recoverPlanVotes(events);
      expect((await events.list({ runId })).events).toMatchObject([
        { kind: "team", action: "plan-approved", runId, projectId: "votes", at },
      ]);
      expect(await countApprovalsToday(events, { projectId: "votes" }, time)).toEqual({ byYou: 0, byLeads: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains one intent per approved revision after resubmission, skips rejection, and adopts an existing append", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(time);
      const events = await setup();
      await store.recoverPlanVotes({ appendOnce: async () => { throw new Error("event disk unavailable"); } });
      await submit("First plan.");
      await review(true);
      expect((await review(true)).text).toContain("no plan waiting");
      await submit("Second plan.");
      await review(false);
      await submit("Third plan.");
      await review(true);
      await submit("Fourth plan.");
      expect(store.get(runId)?.tasks[0].plan).toMatchObject({ status: "pending", text: "Fourth plan." });
      expect(store.get(runId)?.planVoteOutbox).toHaveLength(2);
      expect((await events.list({ runId })).events).toEqual([]);

      const interrupted = new Store(store.dir, () => undefined);
      await interrupted.recoverPlanVotes({ appendOnce: async (...args) => {
        await events.appendOnce(...args);
        throw new Error("interrupted before acknowledgement");
      } });
      const [first] = (await events.list({ runId })).events;
      expect(first).toMatchObject({ action: "plan-approved", runId, projectId: "votes", at });
      const restarted = new Store(store.dir);
      await restarted.recoverPlanVotes(events);
      await restarted.recoverPlanVotes(events);
      expect(restarted.get(runId)?.planVoteOutbox).toBeUndefined();
      expect((await events.list({ runId })).events.map((event) => event.id)).toEqual([
        expect.not.stringMatching(first.id), first.id,
      ]);

      const planEvent = { kind: "team", action: "plan-approved", actor: "lead", text: "Approved" } as const;
      await events.append({ ...planEvent, projectId: "votes" }, new Date(2026, 11, 7, 23, 59, 59).toISOString());
      await events.append({ ...planEvent, projectId: "votes" }, new Date(2026, 11, 9).toISOString());
      await events.append({ ...planEvent, projectId: "other" }, new Date(2026, 11, 8).toISOString());
      await events.append({ kind: "you", action: "gate-approved", actor: "user", text: "Approved", projectId: "votes" }, at);
      await events.append({ kind: "you", action: "gate-sent-back", actor: "user", text: "Sent back", projectId: "votes" }, at);
      expect(await countApprovalsToday(events, { projectId: "votes" }, time)).toEqual({ byYou: 1, byLeads: 2 });
      expect(await countApprovalsToday(events, { allProjects: true }, time)).toEqual({ byYou: 1, byLeads: 3 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("run outcomes, end paths and archived views", () => {
  const runFile = (id: string): Run => JSON.parse(readFileSync(join(root, ".data", "runs", `${id}.json`), "utf8")) as Run;

  const finishedDelegation = async (id: string, leadId = "lead1"): Promise<Run> => {
    const at = "2026-12-01T00:00:00.000Z";
    let run = createRun({ id, leadAgentId: leadId, workspaceId: "w", mode: "delegation", title: `Run ${id}`, now: at });
    run = upsertMember(run, { role: "writer", agentId: "term_w1", title: "writer", task: "Write notes" }, at);
    run = addTasks(run, [{ title: "Write notes", role: "writer" }], "lead", at).run;
    run = { ...run, tasks: run.tasks.map((task) => ({ ...task, state: "doing" as const, owner: "term_w1", ownerTitle: "writer" })) };
    run = finishMember(run, "term_w1", "completed", "Done.", at);
    return store.create(run);
  };

  it("records derived outcome on close, requires a note for an override, and writes the run file", async () => {
    await store.setLead(lead("delegation"));
    const run = await finishedDelegation("R00000101");

    // Override without a note (or blank note) fails and leaves the run active.
    const missingNote = await shim("lead1", "close", { outcome: "partial" });
    expect(missingNote.isError).toBe(true);
    expect(missingNote.text).toContain("Give a note saying why the outcome differs.");
    const blankNote = await shim("lead1", "close", { outcome: "partial", note: "   " });
    expect(blankNote.isError).toBe(true);
    expect(store.get(run.id)!.status).toBe("active");

    // Plain close derives the outcome from the board and writes it to disk.
    const closed = await shim("lead1", "close");
    expect(closed.isError).toBe(false);
    expect(closed.text).toContain("Outcome: done.");
    const saved = runFile(run.id);
    expect(saved).toMatchObject({
      status: "closed",
      endReason: "lead-closed",
      outcome: "done",
      outcomeBy: "plugin",
      derivedOutcome: "done",
      outcomeNote: "",
    });
    expect(saved.endedAt).toBeTruthy();

    // Close with override keeps both the lead's outcome/note and the derived outcome on disk.
    const second = await finishedDelegation("R00000102");
    const overridden = await shim("lead1", "close", { outcome: "partial", note: "Acceptance criterion 2 was skipped." });
    expect(overridden.isError).toBe(false);
    expect(overridden.text).toContain("Outcome: partial (derived: done).");
    const savedOverride = runFile(second.id);
    expect(savedOverride).toMatchObject({
      status: "closed",
      endReason: "lead-closed",
      outcome: "partial",
      outcomeBy: "lead",
      derivedOutcome: "done",
      outcomeNote: "Acceptance criterion 2 was skipped.",
    });
    expect(savedOverride.endedAt).toBeTruthy();
  });

  it("still starts the new run when recording the replaced run's successor fails", async () => {
    await store.setLead(lead("team"));
    const first = await finishedDelegation("R00000104");
    const brief = { title: "Second", goal: "Build v2", requirements: ["Ship it"], acceptance: ["Passes"], constraints: [], outOfScope: [] };
    await store.setPendingBrief("lead1", { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at: new Date().toISOString(), confirmedBy: "panel" });
    const original = store.mutate.bind(store);
    const failing = vi.spyOn(store, "mutate").mockImplementation(async (id, update) => {
      if (id === first.id && (update(first) as { supersededBy?: string | null }).supersededBy) throw new Error("disk full");
      return original(id, update);
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const kicked = await shim("lead1", "kickoff", { userConfirmation: "Confirmed" });
      expect(kicked.isError).toBe(false);
      expect(store.leadRun("lead1", true)?.id).toBeTruthy();
      expect(quiet).toHaveBeenCalled();
    } finally {
      failing.mockRestore();
      quiet.mockRestore();
    }
  });

  it("records replaced when a new run closes the lead's previous active run", async () => {
    await store.setLead(lead("team"));
    const first = await finishedDelegation("R00000103");
    const brief = { title: "Second", goal: "Build v2", requirements: ["Ship it"], acceptance: ["Passes"], constraints: [], outOfScope: [] };
    await store.setPendingBrief("lead1", { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at: new Date().toISOString(), confirmedBy: "panel" });
    const kicked = await shim("lead1", "kickoff", { userConfirmation: "Confirmed" });
    expect(kicked.isError).toBe(false);

    const saved = runFile(first.id);
    expect(saved).toMatchObject({
      status: "closed",
      endReason: "replaced",
      outcome: "done",
      outcomeBy: "plugin",
      derivedOutcome: "done",
    });
    expect(saved.endedAt).toBeTruthy();
    const replacing = store.leadRun("lead1", true);
    expect(replacing?.id).toBeTruthy();
    expect(replacing?.id).not.toBe(first.id);
    expect(saved.supersededBy).toBe(replacing?.id);
    expect(replacing?.supersededBy ?? null).toBeNull();
  });

  it("ends orphaned runs whose lead ended by liveness timer, workspace removal, or before start, while leaving working runs active", async () => {
    // 1. Lead ended by liveness timer (terminal gone).
    await store.setLead({ ...lead("team"), terminalId: "lead_timer", path: join(root, "ws-timer") });
    const timerRun = await finishedDelegation("R00000201", "lead_timer");
    fake.gone.add("lead_timer");
    if (!(await fake.terminalAlive("lead_timer"))) {
      await store.patchLead("lead_timer", { endedAt: "2026-12-01T00:05:00.000Z" });
    }

    // 2. Lead ended by workspace.removed.
    const removedPath = join(root, "ws-removed");
    await store.setLead({ ...lead("team"), terminalId: "lead_ws", path: removedPath });
    const wsRun = await finishedDelegation("R00000202", "lead_ws");
    for (const entry of store.leads()) {
      if (entry.path === removedPath && !entry.endedAt) await store.patchLead(entry.terminalId, { endedAt: "2026-12-01T00:06:00.000Z" });
    }

    // 3. Lead already ended before the run started (and no live lead).
    await store.setLead({ ...lead("team"), terminalId: "lead_before", endedAt: "2026-11-30T23:59:00.000Z" });
    const beforeRun = await finishedDelegation("R00000203", "lead_before");

    // 4. Orphaned run with a member still working stays active.
    await store.setLead({ ...lead("team"), terminalId: "lead_busy", endedAt: "2026-12-01T00:05:00.000Z" });
    let busyRun = createRun({ id: "R00000204", leadAgentId: "lead_busy", workspaceId: "w", mode: "team", title: "Busy", now: "2026-12-01T00:00:00.000Z" });
    busyRun = upsertMember(busyRun, { role: "writer", agentId: "term_busy", title: "writer", task: "Working" }, "2026-12-01T00:00:00.000Z");
    await store.create(busyRun);

    await endOrphanedRuns();

    for (const id of [timerRun.id, wsRun.id, beforeRun.id]) {
      const saved = runFile(id);
      expect(saved).toMatchObject({
        status: "closed",
        endReason: "lead-gone",
        outcome: "done",
        outcomeBy: "plugin",
        derivedOutcome: "done",
      });
      expect(saved.endedAt).toBeTruthy();
    }
    expect(store.get(busyRun.id)!.status).toBe("active");
    expect(runFile(busyRun.id).status).toBe("active");
  });

  it("reads archived runs through runDetail with archived: true and rejects openReport when the workspace is gone", async () => {
    const workspaceDir = join(root, "gone-workspace");
    mkdirSync(workspaceDir, { recursive: true });
    await store.setLead({ ...lead("team"), path: workspaceDir });
    const at = "2026-12-01T00:00:00.000Z";
    let run = createRun({ id: "R00000301", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Archived report", now: at });
    run = upsertMember(run, { role: "writer", agentId: "term_w", title: "writer", task: "" }, at);
    run = addTasks(run, [{ title: "Ship", role: "writer" }], "lead", at).run;
    run = completeTask(claimTask(run, "term_w", "T1", at).run, "term_w", "T1", "done", at).run;
    run = endRun(run, { endReason: "lead-closed", now: "2026-12-01T00:10:00.000Z", lead: { outcome: "partial", note: "Needs follow-up." } });
    await store.create(run);
    await store.archiveRun(run.id);

    const { api } = factoryApi();
    const detail = await api.runDetail({ runId: run.id });
    expect(detail).toMatchObject({
      id: run.id,
      archived: true,
      status: "closed",
      endedAt: "2026-12-01T00:10:00.000Z",
      endReason: "lead-closed",
      outcome: "partial",
      outcomeBy: "lead",
      derivedOutcome: "done",
      outcomeNote: "Needs follow-up.",
    });

    rmSync(workspaceDir, { recursive: true, force: true });
    expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
  });

  describe("openReport when the lead's workspace folder was deleted", () => {
    const setup = async () => {
      const gone = join(root, "gone-worktree");
      mkdirSync(gone, { recursive: true });
      await store.setLead({ ...lead("team"), path: gone, projectId: "proj-1" });
      const run = createRun({ id: "R00000401", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
      await store.create(run);
      rmSync(gone, { recursive: true, force: true });
      return { run, gone };
    };
    const row = (id: string, path: string, extra: Record<string, unknown> = {}) => ({ id, kind: "worktree" as const, name: id, project: "p", projectId: "proj-1", path, branch: null, hostId: null, ...extra });

    it("opens it in the repo's main checkout and writes the link there", async () => {
      const { run } = await setup();
      const main = join(root, "main-checkout");
      mkdirSync(main, { recursive: true });
      const other = join(root, "other-repo");
      mkdirSync(other, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-other", other, { projectId: "proj-2" }), row("w-main", main, { kind: "folder" })]);
      const host = vi.spyOn(worker.host, "call");
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w-main", path: `.conductor/runs/${run.id}.team-run.json` });
      expect(JSON.parse(readFileSync(join(main, ".conductor", "runs", `${run.id}.team-run.json`), "utf8"))).toMatchObject({ agentTeamRun: run.id });
      const rules = readFileSync(join(main, ".conductor", ".gitignore"), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
      expect(rules).toEqual(["runs/"]);
    });

    it("keeps a link already in the fallback checkout", async () => {
      const { run } = await setup();
      const main = join(root, "main-checkout");
      mkdirSync(join(main, ".conductor", "runs"), { recursive: true });
      const file = join(main, ".conductor", "runs", `${run.id}.team-run.json`);
      writeFileSync(file, "original");
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-main", main, { kind: "folder" })]);
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(readFileSync(file, "utf8")).toBe("original");
    });

    it("falls back to the focused workspace only when it is of the same project", async () => {
      const { run } = await setup();
      const focused = join(root, "focused");
      mkdirSync(focused, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-focus", focused)]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-focus", branch: "x", displayName: "x", terminals: [] });
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(readFileSync(join(focused, ".conductor", "runs", `${run.id}.team-run.json`), "utf8")).toContain(run.id);
    });

    it("never opens in a focused workspace of another repo, and writes no link there", async () => {
      const { run } = await setup();
      const elsewhere = join(root, "elsewhere");
      mkdirSync(elsewhere, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-else", elsewhere, { projectId: "proj-9" })]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-else", branch: "x", displayName: "x", terminals: [] });
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
      expect(existsSync(join(elsewhere, ".conductor"))).toBe(false);
    });

    it("derives the project from the workspace id of an adopted lead and prefers the main worktree", async () => {
      const gone = join(root, "gone-adopted");
      mkdirSync(gone, { recursive: true });
      await store.setLead({ ...lead("team"), path: gone, projectId: null, workspaceId: "proj-1::" + gone });
      const run = createRun({ id: "R00000402", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
      await store.create(run);
      rmSync(gone, { recursive: true, force: true });
      const main = join(root, "adopted-main");
      const linked = join(root, "adopted-linked");
      mkdirSync(main, { recursive: true });
      mkdirSync(linked, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-linked", linked), row("w-main", main, { isMainWorktree: true })]);
      const host = vi.spyOn(worker.host, "call");
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w-main", path: `.conductor/runs/${run.id}.team-run.json` });
      expect(existsSync(join(linked, ".conductor"))).toBe(false);
    });

    it("fails only when there is neither a main checkout nor a focused workspace", async () => {
      const { run } = await setup();
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
    });
  });

  it("ends orphaned runs through main.ts's workspace.removed handler and shared sweep", async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "o-"));
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const events = new Map<string, (payload: unknown) => void>();
    let sweepTick: (() => Promise<void>) | undefined;
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const realSetInterval = globalThis.setInterval;
    const intervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 30_000 && typeof fn === "function") {
        sweepTick = fn as () => Promise<void>;
        const dummy = { unref() { return this; } } as unknown as ReturnType<typeof setInterval>;
        return dummy;
      }
      return realSetInterval(fn, ms, ...args);
    }) as typeof setInterval);
    const aliveSpy = vi.spyOn(OrcaAdapter.prototype, "terminalAlive").mockImplementation(async (terminalId) => terminalId !== "lead_timer");
    const rawCliSpy = vi.spyOn(OrcaAdapter.prototype, "rawCli").mockRejectedValue(new Error("no cli in test"));
    const runCliSpy = vi.spyOn(OrcaAdapter.prototype, "runCli").mockRejectedValue(new Error("no cli in test"));

    try {
      process.env.HOME = fakeHome;
      process.env.USERPROFILE = fakeHome;
      const mainRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src"));
      const namespace = dataDir(mainRoot, process.platform, fakeHome);
      const removedPath = join(fakeHome, "ws-removed");
      const alivePath = join(fakeHome, "ws-alive");

      // Seed the store namespace before activate() loads it (state root must be 0o700).
      const stateRoot = join(fakeHome, ".orca-conductor");
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      chmodSync(stateRoot, 0o700);
      const seed = new Store(namespace);
      await seed.load();
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_timer", path: join(fakeHome, "ws-timer") });
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_ws", path: removedPath });
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_alive", path: alivePath });

      const makeDone = (id: string, leadId: string): Run => {
        const at = "2026-12-01T00:00:00.000Z";
        let r = createRun({ id, leadAgentId: leadId, workspaceId: "w", mode: "delegation", title: `Run ${id}`, now: at });
        r = upsertMember(r, { role: "writer", agentId: `w_${id}`, title: "writer", task: "Write" }, at);
        r = addTasks(r, [{ title: "Write", role: "writer" }], "lead", at).run;
        r = { ...r, tasks: r.tasks.map((task) => ({ ...task, state: "doing" as const, owner: `w_${id}`, ownerTitle: "writer" })) };
        return finishMember(r, `w_${id}`, "completed", "Done.", at);
      };
      await seed.create(makeDone("R00000401", "lead_timer"));
      await seed.create(makeDone("R00000402", "lead_ws"));
      await seed.create(makeDone("R00000403", "lead_alive"));

      const fakeHost: OrcaWorker = {
        ...worker,
        events: {
          on: (name, fn) => {
            events.set(name, fn as (payload: unknown) => void);
            return { dispose() { events.delete(name); } };
          },
        },
      };

      await activateWorker(fakeHost);
      expect(events.has("workspace.removed")).toBe(true);
      expect(sweepTick).toBeTypeOf("function");
      expect(intervalSpy.mock.calls.filter(([, ms]) => ms === 30_000)).toHaveLength(1);
      expect(intervalSpy.mock.calls.some(([, ms]) => ms === 120_000)).toBe(false);
      const advanceSweep = async (count: number) => {
        for (let i = 0; i < count; i++) {
          now += 30_000;
          await sweepTick!();
        }
      };

      // Wait for the workspace removal to persist before driving the shared sweep.
      events.get("workspace.removed")!({ workspaceId: "w", path: removedPath });
      await vi.waitFor(() => {
        const index = JSON.parse(readFileSync(join(namespace, "index.json"), "utf8"));
        expect(index.leads.lead_ws.endedAt).toBeTruthy();
      });
      const readDisk = (id: string): Run => JSON.parse(readFileSync(join(namespace, "runs", `${id}.json`), "utf8")) as Run;
      await advanceSweep(3);
      expect(readDisk("R00000402").status).toBe("active");
      expect(aliveSpy).not.toHaveBeenCalledWith("lead_timer");

      await advanceSweep(1);
      expect(readDisk("R00000402").status).toBe("closed");
      expect(readDisk("R00000401").status).toBe("active"); // One missed liveness pass is not enough.
      expect(aliveSpy.mock.calls.filter(([id]) => id === "lead_timer")).toHaveLength(1);

      await advanceSweep(3);
      expect(readDisk("R00000401").status).toBe("active");
      await advanceSweep(1);
      expect(aliveSpy.mock.calls.filter(([id]) => id === "lead_timer")).toHaveLength(2);

      for (const id of ["R00000401", "R00000402"]) {
        const saved = readDisk(id);
        expect(saved).toMatchObject({
          status: "closed",
          endReason: "lead-gone",
          outcome: "done",
          outcomeBy: "plugin",
          derivedOutcome: "done",
        });
        expect(saved.endedAt).toBeTruthy();
      }
      // Live lead's run remains active.
      expect(readDisk("R00000403")).toMatchObject({ status: "active", endedAt: null, endReason: null, outcome: null });
    } finally {
      deactivateWorker();
      intervalSpy.mockRestore();
      clock.mockRestore();
      aliveSpy.mockRestore();
      rawCliSpy.mockRestore();
      runCliSpy.mockRestore();
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

it("builds the API without an intake dependency and rejects intake calls", async () => {
  const dir = join(root, ".data");
  const api = createApi({ adapter: fake, store, workItems: new WorkItems(dir), eventLog: new EventLog(dir), settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  await expect(api.intakePending()).rejects.toThrow("Intake is not available");
});

it.each([true, false])("discovers scheduled intake only when the verified route port is enabled (%s)", async (enabled) => {
  const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "o-intake-")));
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  const projectPath = join(fakeHome, "checkout");
  const projectId = "proj-intake";
  const folder = join(projectPath, ".conductor", "workstreams");
  const repository = "acme/app";
  const workerRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src"));
  const namespace = dataDir(workerRoot, process.platform, fakeHome);
  const listIssues = vi.fn(async () => [{
    number: 44, title: "Handle a bug", body: "See src/ui/panel.tsx", state: "open" as const,
    url: `https://github.com/${repository}/issues/44`, labels: ["factory", "bug"], author: "tester", createdAt: "2026-03-01T10:00:00Z",
  }]);
  const commands = new Map<string, (input: unknown) => unknown>();
  const fakeHost: OrcaWorker = {
    ...worker,
    host: {
      ...worker.host,
      call: async <T,>(method: string) => (method === "project.list"
        ? { projects: [{ id: projectId, name: "Intake fixture", hostId: "local", path: projectPath }] }
        : {}) as T,
    },
    panels: {
      ...worker.panels,
      handle: (name, handler) => {
        commands.set(name, (input) => handler(input, {}));
        return { dispose() { commands.delete(name); } };
      },
    },
  };
  let scheduledTick: (() => void) | undefined;
  const interval = globalThis.setInterval;
  const capture = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 60_000 && typeof fn === "function") {
      scheduledTick = () => fn();
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }
    return interval(fn, ms, ...args);
  }) as typeof setInterval);
  try {
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    mkdirSync(folder, { recursive: true });
    const support = FLOW_PRESETS.find(({ id }) => id === "support")!;
    writeFileSync(join(folder, "support.flow.json"), JSON.stringify(support.flow));
    writeFileSync(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { repository } } }));
    await activateWorker(fakeHost, {
      ...(!enabled && { scheduledIntake: false }),
      intakePorts: { github: () => ({
        listIssues, getIssue: async () => null, findIssuesByMarker: async () => [],
        createIssue: async () => { throw new Error("Scheduled intake must not create remote issues."); },
        ensureLabel: async () => { throw new Error("Scheduled intake must not alter remote labels."); },
        addLabel: async () => { throw new Error("Scheduled intake must not alter remote labels."); },
      }) },
    });
    const persisted = new WorkItems(namespace);
    if (!enabled) {
      expect(scheduledTick).toBeUndefined();
      expect(await commands.get("api.intakeSweep")!({ projectId })).toMatchObject({ skipped: "receipt-unwired" });
      expect(listIssues).not.toHaveBeenCalled();
      expect(await persisted.all()).toEqual([]);
      return;
    }
    expect(scheduledTick).toBeTypeOf("function");
    scheduledTick!();
    const intake = new IntakeStore(namespace);
    await vi.waitFor(async () => {
      expect(await intake.sweepState(projectId)).toMatchObject({ result: "ran" });
    });
    expect(listIssues).toHaveBeenCalledOnce();
    expect(await intake.listClaims(projectId)).toEqual([]);
    const [queued] = await persisted.queuedRouteEntries(projectId);
    expect(queued).toMatchObject({ identity: { ordinal: 0 }, item: { flow: null, visits: [{ workstream: "support", stage: "in" }] } });
    expect(queued.operationId).toMatch(/^intake-route:/);
    const { events } = await new EventLog(namespace).list();
    expect(events.filter(({ action }) => action === "routed")).toEqual([expect.objectContaining({ itemId: queued.item.id, projectId, actor: "conductor" })]);
  } finally {
    deactivateWorker();
    capture.mockRestore();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
