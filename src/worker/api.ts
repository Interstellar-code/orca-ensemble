// What the panel, the team editor and the run report ask the worker for (`plugin.request`).
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { ApprovalError, approvalState, type ApprovalRecord } from "../shared/approvals";
import { excerpt, taskOf, type Run } from "../shared/collab";
import { resolveDecisionPoints, type FactorySettings, type RoutingRule } from "../shared/factory-settings";
import { escalationWhy, reworkState } from "../shared/gates";
import { effectiveMode, isTeamMode, PLUGIN_MESSAGE_PREFIX, type TeamMode } from "../shared/modes";
import * as P from "../shared/prompt";
import { plannerPrompt } from "../shared/planner";
import { PRESET_TEAM_IDS } from "../shared/preset-teams";
import { teamFileName, TEAMS_DIR, KNOWN_AGENTS, PROJECT_DIR } from "../shared/team";
import { blankTeam, checkTeam, newPresetId, teamTitle, type Preset, type Team } from "../shared/team";
import type { AppState, ApprovalLookup, ApprovalSelector, ApprovalView, ArchivedRunView, EventsQuery, FactoryEventPage, FactorySettingsView, FlowsView, FlowWriteView, IntakeApi, ItemsQuery, LeadView, PendingBriefView, ProjectSelector, ProjectView, RunDetail, RunListQuery, RunView, StartInput, WorkItemSummary, WorkItemView } from "../shared/views";
import type { OwnerRouteInput, RoutingFailure, RoutesByProject, RoutingTestView, RoutingView, RouteTargetsView } from "../shared/views";
import type { FactoryStatusResult, WorkItemFlowView } from "../shared/views";
import type { ApprovalLink, ApprovalsQuery, ApprovalsView } from "../shared/views";
import type { WorkstreamsSelector, WorkstreamsView } from "../shared/views";
import type { RunFactory } from "../shared/views";
import { isWorkItemId } from "../shared/factory-ids";
import { currentVisit, EVENT_ID, FACTORY_EVENT_KINDS, itemLabel, WORK_ITEM_KINDS, WORK_ITEM_STATUSES, type WorkItem } from "../shared/work-items";
import type { Flow } from "../shared/workstream-flow";
import type { OrcaAdapter, WorkspaceRow } from "./adapter";
import { surfaceOf } from "../shared/agents";
import { LaunchRefused } from "./adapter";
import { createApprovalQueue, type ApprovalQueueDeps, type ApprovalQueueScope, type ApprovalSource } from "./approval-queue";
import type { ApprovalJournalRecord } from "./approvals-log";
import { approvalView, approvalWorkspace, pendingBriefRevision } from "./approval-grants";
import type { ApprovalService } from "./approvals";
import { advance, resolveModel } from "./collab";
import { describeRun, waitsForChecks } from "./run-factory";
import { listRuns, projectsByPath } from "./runs-list";
import { newLaunchId, type LeadSession, type Store, type TeamSource } from "./store";
import { mutatePresets, readPresets, resolveNamedTeam, saveTeamFile, teamFiles, teamOfLead } from "./teams";
import { modelChoices } from "./model-choices";
import { baseName, isWslPath } from "../shared/paths";
import { OrcaModels } from "./orca-models";
import type { EventLog } from "./event-log";
import { readPlanDigest } from "./plan-import";
import { factoryRoot, type FactoryProject } from "./factory-root";
import { editRoutingRules, readFactorySettings, saveFactorySettings, type FactorySettingsSaveResult, type RoutingEdit, type SettingsWriteOptions } from "./factory-settings";
import { FactoryState, factoryHeldCount } from "./factory-state";
import type { ProjectProblems } from "./project-problems";
import { buildFactorySummary, type FactorySummaryDeps } from "./factory-summary";
import { launchLead, noteLaunchAdjustment } from "./stage-runner";
import { FactoryWriter } from "./factory-writer";
import { RoutingReadError, type RoutingService } from "./routing";
import type { WorkItems } from "./work-items";
import { readWorkstreams } from "./workstreams";
import { hasRoutingTarget, installFlowPreset, listWorkstreamFlows, saveWorkstreamFlow } from "./workstream-flows";

export interface ApiDeps {
  /** An agent's state, events first, then a probe of its terminal. */
  live?: (terminalId: string) => string | null;
  adapter: OrcaAdapter;
  /** Orca's own model lists (tests pass their own). */
  models?: OrcaModels;
  store: Store;
  workItems: WorkItems;
  eventLog: EventLog;
  approvals?: ApprovalService;
  /** Optional so a caller that never serves intake need not stub it; handlers then reject. */
  intake?: IntakeApi;
  factoryWriter?: FactoryWriter;
  factoryState?: FactoryState;
  intakeSweepRunning?: (projectId: string) => boolean;
  routing?: RoutingService;
  approvalReads?: ApprovalReads;
  installedHandoffs?: FactorySummaryDeps["installedHandoffs"];
  /** Why the factory engine cannot load a project; shown in the factory summary. */
  projectProblems?: Pick<ProjectProblems, "list">;
  /** Supplied only by the verified owner channel; never read authority from request JSON. */
  authorizeFactoryWrite?: (request: FactoryProject & { action: "saveFactorySettings" | "saveFlow" | "routingAdd" | "routingRemove" | "routingMove"; payload: unknown }, context: unknown) => Promise<boolean>;
  validateFactoryRoutingTarget?: (root: string, target: RoutingRule["goesTo"]) => Promise<boolean>;
  settings(): Promise<AppState["settings"]>;
  problems(): string[];
  /** The platform the worker and its agents run on; the worker's own unless a test sets it. */
  platform?: NodeJS.Platform;
}

const factorySelectorSchema = z.strictObject({ projectId: z.string().optional(), workspacePath: z.string().optional() });
const routingFacts = z.object({
  kind: z.enum(WORK_ITEM_KINDS).default("chore"),
  labels: z.array(z.string()).default(() => []),
  files: z.array(z.string()).default(() => []),
});

function routingFailure(code: string, message: string, path = ""): RoutingFailure {
  return { ok: false, error: { code, path, message } };
}

/** How much of a run the panel's session list carries; `compact` is for older sessions, whose full run opens on demand. */
export type RunViewSize = "full" | "compact";
/** Events the flow diagram draws; a compact run keeps only these. */
const COMPACT_EVENTS = 18;

export function runView(run: Run, memberOf: (agentId: string) => { agent: string; model?: string } | undefined = () => undefined, factory?: RunFactory | null, size: RunViewSize = "full"): RunView {
  const compact = size === "compact";
  return {
    id: run.id,
    itemId: run.itemId ?? null,
    ...(factory && { factory }),
    mode: run.mode,
    title: run.title,
    status: run.status,
    round: run.round,
    rounds: run.rounds,
    planApproval: run.planApproval,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    derivedOutcome: run.derivedOutcome,
    supersededBy: run.supersededBy ?? null,
    outcomeNote: run.outcomeNote,
    brief: run.brief ? { title: run.brief.title, goal: run.brief.goal, acceptance: run.brief.acceptance } : null,
    members: run.members.map((member) => {
      const record = memberOf(member.agentId);
      return { role: member.role, agentId: member.agentId, title: member.title, state: member.state, task: excerpt(member.task, 280), retired: member.retired, agent: record?.agent ?? null, model: record?.model ?? null };
    }),
    tasks: run.tasks.map((task) => ({ id: task.id, title: excerpt(task.title, 160), role: task.role, state: task.state, ownerTitle: task.ownerTitle, waitingOn: task.state === "todo" ? task.deps.filter((dep) => taskOf(run, dep)?.state !== "done") : [], plan: task.plan?.status ?? null, sentBack: task.feedback !== "" && task.state !== "done" })),
    posts: (compact ? [] : run.posts.slice(-40)).map((post) => ({ seq: post.seq, round: post.round, author: post.author, kind: post.kind, text: excerpt(post.text, 600), to: post.to, at: post.at })),
    postCount: run.posts.length,
    claims: run.claims.map((claim) => ({ role: claim.role, path: claim.path || "." })),
    events: run.events.slice(compact ? -COMPACT_EVENTS : -60).map((event) => (event.note.length > 240 ? { ...event, note: excerpt(event.note, 240) } : event)),
    eventCount: run.events.length,
    batches: run.batches.map((batch) => ({ round: batch.round, title: excerpt(batch.title, 120), packets: batch.taskIds.length, warnings: batch.warnings.length, followUp: batch.followUp, summarized: batch.summaryAt !== null })),
  };
}

function detailView(run: Run, deps: ApiDeps, archived: boolean, factory: RunFactory | null): RunDetail {
  return {
    id: run.id,
    itemId: run.itemId ?? null,
    ...(factory && { factory }),
    archived,
    leadAgentId: run.leadAgentId,
    mode: run.mode,
    title: run.title,
    reason: run.reason,
    status: run.status,
    round: run.round,
    rounds: run.rounds,
    planApproval: run.planApproval,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    derivedOutcome: run.derivedOutcome,
    supersededBy: run.supersededBy ?? null,
    outcomeNote: run.outcomeNote,
    brief: run.brief,
    plan: run.plan ?? null,
    signals: run.signals ?? null,
    leadReadSeq: run.leadReadSeq,
    members: run.members.map((member) => {
      const record = deps.store.member(member.agentId);
      return { role: member.role, agentId: member.agentId, title: member.title, state: member.state, task: excerpt(member.task, 6000), result: member.result, collected: member.collected, readSeq: member.readSeq, inboxSeq: member.inboxSeq, retired: member.retired, dispatchedAt: member.dispatchedAt, agent: record?.agent ?? null, model: record?.model ?? null, live: deps.adapter.stateOf(member.agentId) };
    }),
    tasks: run.tasks.map((task) => ({ id: task.id, title: task.title, detail: task.detail, role: task.role, deps: task.deps, waitingOn: task.state === "todo" ? task.deps.filter((dep) => taskOf(run, dep)?.state !== "done") : [], files: task.files, state: task.state, owner: task.owner, ownerTitle: task.ownerTitle, result: task.result, plan: task.plan ? { text: task.plan.text, status: task.plan.status, feedback: task.plan.feedback, delivered: task.plan.delivered } : null, feedback: task.feedback, createdBy: task.createdBy, updatedAt: task.updatedAt })),
    posts: run.posts.slice(-300).map((post) => ({ ...post, text: excerpt(post.text, 6000) })),
    claims: run.claims.map((claim) => ({ ...claim, path: claim.path || "." })),
    events: run.events,
    batches: run.batches.map((batch) => ({ ...batch })),
  };
}

function pendingView(lead: LeadSession): PendingBriefView | null {
  const pending = lead.brief;
  if (!pending) return null;
  return {
    brief: pending.brief,
    roles: pending.roles,
    rounds: pending.rounds,
    planApproval: pending.planApproval,
    tasks: (pending.tasks ?? []).map((task) => ({ title: task.title, detail: task.detail ?? "", role: task.role ?? null, after: (task.after ?? []).map(String), files: task.files ?? [] })),
    at: pending.at,
    revision: pendingBriefRevision(pending),
    plan: pending.plan ?? null,
    confirmed: pending.confirmedBy === "panel",
  };
}

const sourceText = (lead: LeadSession) => (lead.source.kind === "file" ? lead.source.file : lead.source.kind === "preset" ? "preset" : "inline");

/** Sessions the panel list carries in full: the focused workspace's and the live ones first, then the newest, up to this many. */
const FULL_SESSIONS = 12;
/** The host refuses a plugin answer over 1 MiB; stay well under it so a state that grows a little still loads. */
export const STATE_BUDGET_BYTES = 640 * 1024;

/**
 * Keeps the panel's state under the host's answer limit. The list is ordered with what matters first (focused, live,
 * newest), so the oldest sessions go first and the number left out is reported in `trimmed`.
 */
export function fitState(state: AppState, budget = STATE_BUDGET_BYTES): AppState {
  const size = (value: AppState) => Buffer.byteLength(JSON.stringify(value));
  if (size(state) <= budget) return state;
  // Binary search for the most sessions that fit; the rest of the state is not trimmed.
  let low = 0;
  let high = state.leads.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size({ ...state, leads: state.leads.slice(0, middle) }) <= budget) low = middle;
    else high = middle - 1;
  }
  return { ...state, leads: state.leads.slice(0, low), trimmed: { leads: state.leads.length - low } };
}

function workspaceProjectId(workspaceId: string | null): string | null {
  const at = workspaceId?.indexOf("::") ?? -1;
  return workspaceId && at > 0 ? workspaceId.slice(0, at) : null;
}

async function leadView(deps: ApiDeps & { live: (terminalId: string) => string | null }, lead: LeadSession, describe: (run: Run) => Promise<RunFactory | null>, size: RunViewSize = "full"): Promise<LeadView> {
  const { team, source } = await teamOfLead(deps.adapter.orca, lead);
  const run = deps.store.leadRun(lead.terminalId, false);
  const state = (lead.endedAt ? "ended" : deps.live(lead.terminalId) ?? "unknown") as LeadView["state"];
  const name = baseName(lead.path);
  return {
    terminalId: lead.terminalId,
    workspaceId: lead.workspaceId,
    projectId: lead.projectId,
    workspaceName: name,
    path: lead.path,
    teamTitle: teamTitle(team, source),
    source: sourceText(lead),
    // Role instructions and candidate notes can run to several KB per session; the panel only shows these three.
    team: { mode: team.mode, lead: team.lead, ...(team.preset && { preset: team.preset }) },
    configured: team.mode,
    override: lead.mode,
    locked: lead.locked,
    effective: effectiveMode(team.mode, lead.mode, lead.locked),
    state,
    createdAt: lead.createdAt,
    ended: lead.endedAt !== null,
    roles: lead.roles.map((role) => ({ name: role.name, candidate: role.candidate, agent: role.agent, model: role.model })),
    members: deps.store.members().filter((member) => member.leadTerminalId === lead.terminalId).map((member) => ({ terminalId: member.terminalId, role: member.role, title: member.title, agent: member.agent, model: member.model, state: (deps.live(member.terminalId) ?? (lead.endedAt ? "ended" : "unknown")) as LeadView["state"] })),
    // A compact (older) session that has ended no longer waits on its brief.
    pendingBrief: size === "compact" && lead.endedAt ? null : pendingView(lead),
    run: run ? runView(run, (agentId) => deps.store.member(agentId), await describe(run), size) : null,
    runCount: deps.store.allRuns().filter((entry) => entry.leadAgentId === lead.terminalId).length,
  };
}

/** Creates the report link on first open, preserving any link already in the lead's checkout. */
async function runReportFile(root: string, runId: string): Promise<string> {
  const relative = `${PROJECT_DIR}/runs/${runId}.team-run.json`;
  await mkdir(join(root, PROJECT_DIR, "runs"), { recursive: true });
  const ignore = join(root, PROJECT_DIR, ".gitignore");
  await writeFile(ignore, "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch(() => undefined);
  const contents = JSON.stringify({ agentTeamRun: runId, note: "Opens the Conductor run report. The run itself is kept by the plugin." }, null, 2) + "\n";
  await writeFile(join(root, relative), contents, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  return relative;
}

function validateLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
}

function itemProgress(item: WorkItem): Pick<WorkItemView, "currentStage" | "runCount"> {
  const runs = new Set<string>();
  for (const visit of item.visits) if (visit.runId !== null) runs.add(visit.runId);
  return { currentStage: currentVisit(item)?.stage ?? null, runCount: runs.size };
}

const intakeUnavailable = async (): Promise<never> => { throw new Error("Intake is not available in this worker."); };
const unavailableIntake: IntakeApi = {
  intakeStatus: intakeUnavailable, intakeAdd: intakeUnavailable, intakeResume: intakeUnavailable, intakeAddOutcome: intakeUnavailable,
  intakeIssues: intakeUnavailable, intakeSend: intakeUnavailable, intakeSendOutcome: intakeUnavailable, intakePending: intakeUnavailable,
  intakeSweep: intakeUnavailable, intakeAutomations: intakeUnavailable, factoryPending: intakeUnavailable,
};

interface ProjectionProject {
  flows: Map<string, Flow>;
  settings: FactorySettings;
  reworkLimit: number;
}

function projectItemFlow(item: WorkItem, project: ProjectionProject | null): WorkItemFlowView | null {
  const { flow } = item;
  if (!flow) return null;
  const visit = currentVisit(item);
  const graph = flow.workstream ? project?.flows.get(flow.workstream) : undefined;
  const block = graph?.blocks.find(({ id }) => id === flow.block);
  const awaiting = flow.awaiting;
  const outcome = flow.gateOutcome?.visit === flow.visit ? flow.gateOutcome : undefined;
  const waiting = item.status === "needs" && awaiting?.code === "gate-waiting" && awaiting.at === visit?.at;
  const timedOut = item.status === "escalated" && awaiting?.code === "gate-timeout";
  const state = outcome?.decision === "changes" ? "sent-back" : outcome?.decision ?? (waiting ? "waiting" : timedOut ? "timed-out" : null);
  const gate: WorkItemFlowView["gate"] = !flow.takenOver && state && flow.visit && block?.kind === "gate" && visit?.stage === block.id ? {
    workstream: visit.workstream, block: block.id, title: block.title, purpose: block.purpose ?? null,
    visit: flow.visit, visitAt: visit.at, state,
    canSendBack: (waiting || timedOut) && !outcome && Boolean(graph?.links.some(({ from, on }) => from === block.id && on === "changes")),
    operationId: outcome?.operationId ?? null, note: outcome?.note ?? null,
  } : null;
  const continuation = awaiting?.continuation ?? flow.retry?.continuation;
  const target = continuation?.target ?? (visit ? { workstream: visit.workstream, block: visit.stage } : null);
  const targetBlock = target && project?.flows.get(target.workstream)?.blocks.find(({ id }) => id === target.block);
  const edge = continuation?.kind === "edge" ? project?.flows.get(continuation.source.workstream)?.links.find(({ id }) => id === continuation.linkId) : undefined;
  const priorEdge = !continuation && visit?.via ? graph?.links.find(({ id }) => id === visit.via) : undefined;
  return {
    gate,
    escalation: awaiting?.kind === "escalation" ? {
      code: awaiting.code, why: escalationWhy(awaiting, targetBlock?.title), at: awaiting.at,
      workstream: flow.workstream, block: flow.block, visit: flow.visit ?? null, visitAt: visit?.at ?? null,
      retryable: Boolean(awaiting.continuation) && (awaiting.code === "rework-limit" || awaiting.code === "command-stopped"),
    } : null,
    held: flow.held ? { next: flow.held.next, since: flow.held.since } : null,
    rework: target && project ? reworkState(flow, target, project.settings.gates,
      targetBlock && targetBlock.kind === "team" ? targetBlock.reworkMax : undefined, (edge ?? priorEdge)?.max) : null,
  };
}

interface LocalProject {
  id: string;
  name: string;
  kind: "git" | "folder";
  path: string;
  hostId: string;
  hidden?: boolean;
}

async function localProjects(adapter: OrcaAdapter): Promise<LocalProject[]> {
  const rows = await adapter.orca.host.call<{ projects: LocalProject[] }>("project.list", {}).then((result) => result.projects ?? []).catch(() => []);
  return rows.filter((entry) => !entry.hidden && entry.hostId === "local");
}

async function focusedProjectInfo(adapter: OrcaAdapter, workspaces: WorkspaceRow[], projects: LocalProject[]) {
  const context = await adapter.focusedWorkspace().catch(() => null);
  const focusedId = context?.workspaceId ?? null;
  const focusedRow = focusedId ? workspaces.find((row) => row.id === focusedId || focusedId.endsWith(`::${row.path}`)) : undefined;
  const focusedPath = focusedRow?.path ?? (focusedId?.includes("::") ? focusedId.slice(focusedId.indexOf("::") + 2) : null);
  const focusedProject = projects.find((project) => project.id === focusedRow?.projectId) ?? projects.find((project) => focusedPath === project.path);
  return { context, focusedId, focusedPath, focusedProject, focusedProjectId: focusedRow?.projectId ?? focusedProject?.id ?? null };
}

const approvalsSelector = z.strictObject({
  projectId: z.string().min(1).optional(), workspacePath: z.string().refine(isAbsolute).optional(), allProjects: z.boolean().optional(),
});
const approvalsQuery = approvalsSelector.extend({
  filter: z.enum(["all", "plans", "ui", "escalations"]).optional(), limit: z.int().min(1).max(200).optional(),
  comingUpLimit: z.int().min(0).max(200).optional(), actionableOnly: z.boolean().optional(), cardId: z.string().min(1).optional(),
});
const approvalLinkInput = approvalsSelector.extend({
  cardId: z.string().min(1), revision: z.string().min(1), kind: z.enum(["plan", "run", "run-report", "lead", "item"]),
});
type OpenApprovalLink = ApprovalSelector & { cardId: string; revision: string; kind: ApprovalLink["kind"] };
type OpenApprovalLinkResult = { ok: true; target?: { kind: "run"; runId: string } | { kind: "item"; itemId: string } }
  | { ok: false; error: "stale" | "gone" | "unsupported" | "host-failed"; message: string };

export interface ApprovalReads {
  readResolved(context: ApprovalQueueScope, query?: ApprovalsQuery): Promise<ApprovalsView>;
  context(selector?: ApprovalSelector): Promise<ApprovalQueueScope>;
  read(query?: ApprovalsQuery): Promise<ApprovalsView>;
  resolve(selector: ApprovalSelector, cardId: string): Promise<ApprovalSource | null>;
}

export function createApprovalReads(
  { adapter, store, workItems, eventLog, routing }: Pick<ApiDeps, "adapter" | "store" | "workItems" | "eventLog" | "routing">,
  options: { project?: ApprovalQueueDeps["project"]; clock?: () => string; last?: () => Promise<ApprovalJournalRecord | null> } = {},
): ApprovalReads {
  const queue = createApprovalQueue({
    items: workItems, store, events: eventLog, last: options.last, clock: options.clock ?? (() => new Date().toISOString()),
    project: options.project ?? (async (projectId) => {
      const selected = await factoryRoot(adapter, { projectId });
      if (!selected.ok) return null;
      const [flows, config] = await Promise.all([listWorkstreamFlows(selected, async () => true), readFactorySettings(selected.root)]);
      if (!flows.ok) throw new Error(flows.error.message);
      if (!config.ok) throw new Error(config.error.message);
      return { root: selected.root, settings: config.settings,
        flows: Object.fromEntries([...flows.flows.map(({ id, flow }) => [id, { flow }] as const), ...flows.bad.map(({ id, message }) => [id, { error: message }] as const)]) };
    }),
    targets: async (projectId) => {
      if (!routing) return [];
      const selected = await factoryRoot(adapter, { projectId });
      if (!selected.ok) throw new Error(selected.error.message);
      return routing.targets(selected);
    },
  });
  async function context(selector: ApprovalSelector = {}): Promise<ApprovalQueueScope> {
    const parsed = approvalsSelector.parse(selector);
    const [projects, workspaces] = await Promise.all([
      localProjects(adapter), adapter.listWorkspaces().catch(() => []), store.load(),
    ]);
    const { workspacePath } = parsed;
    let projectId = parsed.projectId ?? null;
    let allProjects = parsed.allProjects === true;
    let reason: ApprovalsView["scope"]["reason"] = null;
    if (allProjects) projectId = null;
    else if (!projectId && workspacePath !== undefined) {
      const selected = await factoryRoot(adapter, { workspacePath });
      if (selected.ok) projectId = selected.projectId;
      else if (selected.error.code !== "no_project") throw new Error(selected.error.message);
    } else if (!projectId) {
      allProjects = parsed.allProjects ?? (await adapter.orca.storage.get("panel.allProjects")) === true;
      if (!allProjects) {
        projectId = (await focusedProjectInfo(adapter, workspaces, projects)).focusedProjectId;
        if (!projectId) reason = "no-focused-project";
      }
    }
    return { scope: { projectId, allProjects, reason }, projects,
      projectsByPath: projectsByPath([...projects.map(({ id, path }) => ({ path, projectId: id })), ...workspaces]),
      leads: resolveProjects(store.leads(), workspaces) };
  }
  return {
    context,
    async read(query = {}) {
      const { projectId, workspacePath, allProjects, ...fields } = approvalsQuery.parse(query);
      return queue.read(await context({ projectId, workspacePath, allProjects }), fields);
    },
    readResolved: queue.read,
    async resolve(selector, cardId) {
      return queue.resolve(await context(selector), cardId);
    },
  };
}

function resolveProjects(leads: LeadSession[], workspaces: WorkspaceRow[]): LeadSession[] {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace.projectId]));
  const byPath = projectsByPath(workspaces);
  return leads.map((lead) => lead.projectId != null ? lead : {
    ...lead,
    projectId: workspaceProjectId(lead.workspaceId) ?? (lead.workspaceId ? byId.get(lead.workspaceId) : null) ?? byPath.get(lead.path) ?? null,
  });
}

export function createApi(deps: ApiDeps) {

  const { adapter, store, workItems, eventLog } = deps;
  const approvalReads = deps.approvalReads ?? createApprovalReads(deps);
  const orca = adapter.orca;
  const orcaModels = deps.models ?? new OrcaModels((args, timeoutMs) => adapter.runCli(args, timeoutMs));
  const factoryWriter = deps.factoryWriter ?? new FactoryWriter(workItems, eventLog, () => new Date().toISOString());
  const factoryState = deps.factoryState ?? new FactoryState(dirname(store.dir), store.dir, { writer: factoryWriter, items: workItems });

  async function loadProjectView(id: string): Promise<ProjectionProject | null> {
    const selected = await factoryRoot(adapter, { projectId: id });
    if (!selected.ok) return null;
    const [catalog, config] = await Promise.all([listWorkstreamFlows(selected, async () => false), readFactorySettings(selected.root)]);
    if (!catalog.ok || !config.ok) return null;
    return { flows: new Map(catalog.flows.map(({ id, flow }) => [id, flow])), settings: config.settings, reworkLimit: config.settings.gates.reworkLimit };
  }

  function projectViews() {
    const projects = new Map<string, Promise<ProjectionProject | null>>();
    return (id: string) => {
      let project = projects.get(id);
      if (!project) projects.set(id, project = loadProjectView(id));
      return project;
    };
  }

  function runDescriptions(existingItems?: ReadonlyMap<string, WorkItem>) {
    const project = projectViews();
    return (run: Run) => describeRun(run, {
      item: async (id) => (existingItems ? existingItems.get(id) : await workItems.get(id)) ?? null,
      project,
    });
  }

  async function factoryControl(selector: ProjectSelector, pause = false): Promise<FactoryStatusResult> {
    if (!factorySelectorSchema.safeParse(selector).success) {
      return { ok: false, error: { code: "invalid_selector", path: "", message: "Select one factory project." } };
    }
    const project = await factoryRoot(adapter, selector);
    if (!project.ok) return project;
    const { projectId, root } = project;
    const before = await factoryState.isPaused(projectId);
    if (!before.ok) return { ok: false, error: before.error };
    const config = await readFactorySettings(root);
    if (!config.ok) return config;
    let change: { changed: boolean } | undefined;
    if (pause) {
      const replay = async () => {
        try {
          return await factoryState.recoverAudit();
        } catch {
          return { ok: false as const, error: { code: "event_failed" as const, path: root,
            message: "Could not publish the factory audit. Read the factory status before retrying." } };
        }
      };
      const recovered = await replay();
      if (!recovered.ok) return recovered;
      const result = await factoryState.setPaused(projectId, true, new Date().toISOString());
      if (!result.ok) return result;
      change = { changed: result.changed };
      const audited = await replay();
      if (!audited.ok) return audited;
    }
    const state = pause ? await factoryState.isPaused(projectId) : before;
    if (!state.ok) return { ok: false, error: state.error };
    const enabled = config.settings.intake.manual.enabled || config.settings.intake.github.enabled;
    const running = deps.intakeSweepRunning?.(projectId) ?? false;
    return { ok: true, projectId, paused: state.paused, pausedSince: state.since,
      heldCount: factoryHeldCount(await workItems.all(), projectId), ...change,
      sweep: { state: running ? "running" : enabled ? "waiting" : "off",
        pausedReason: state.paused ? "paused" : running ? "busy" : enabled ? null : "intake-off" } };
  }

  async function settingsView(project: FactoryProject, result: FactorySettingsSaveResult): Promise<FactorySettingsView> {
    if (!result.ok) return result;
    const state = await factoryState.isPaused(project.projectId);
    return {
      ...result, ...project, paused: state.paused, pausedSince: state.since,
      ...(!state.ok && { stateError: state.error }),
      decisions: resolveDecisionPoints(result.settings),
    };
  }

  async function writeSettings(
    selector: ProjectSelector, action: "saveFactorySettings" | "routingAdd" | "routingRemove" | "routingMove", payload: unknown,
    ownerContext: unknown, save: (root: string, options: SettingsWriteOptions) => Promise<FactorySettingsSaveResult>,
  ): Promise<FactorySettingsView> {
    const project = await factoryRoot(adapter, selector);
    if (!project.ok) return project;
    const path = join(project.root, PROJECT_DIR, "factory.json");
    if (ownerContext === undefined || !await deps.authorizeFactoryWrite?.({ ...project, action, payload }, ownerContext)) {
      return { ok: false, error: { code: "owner_unverified", path, message: "Only the verified owner can save factory settings." } };
    }
    const { factoryWriter, validateFactoryRoutingTarget } = deps;
    if (!factoryWriter) {
      return { ok: false, error: { code: "event_failed", path, message: "The factory activity writer is unavailable. Settings were not saved." } };
    }
    const saved = await save(project.root, {
      validateTarget: (target) => (validateFactoryRoutingTarget ?? hasRoutingTarget)(project.root, target),
      audit: {
        namespace: store.dir, projectId: project.projectId,
        append: ({ operationId, projectId, at }) => factoryWriter.recordOnce(`settings-save:${operationId}`, {
          kind: "you", action: "settings-changed", text: "Factory settings changed", actor: "user", projectId,
        }, at),
      },
    });
    return settingsView(project, saved);
  }

  function writeRouting(selector: ProjectSelector, edit: RoutingEdit, ownerContext: unknown) {
    const action = edit.action === "add" ? "routingAdd" : edit.action === "remove" ? "routingRemove" : "routingMove";
    return writeSettings(selector, action, edit, ownerContext, (root, options) => editRoutingRules(root, edit, options));
  }

  async function readRouting<T>(project: FactoryProject, read: (routing: RoutingService) => Promise<T>): Promise<T | RoutingFailure> {
    if (!deps.routing) return routingFailure("read_failed", "Factory routing is not available.", project.root);
    try {
      return await read(deps.routing);
    } catch (error) {
      if (error instanceof RoutingReadError) return { ok: false, error: error.serviceError };
      throw error;
    }
  }

  function projectRouting(project: FactoryProject): Promise<RoutingView> {
    return readRouting(project, async (routing) => ({
      ok: true, projectId: project.projectId, ...await routing.list(project),
      manual: { when: "Manual request", workstream: "Conductor decides", firstStage: "Planning or Triage" },
    }));
  }

  function flowTeamResolver(root: string) {
    return async (name: string) => !!await resolveNamedTeam(orca, root, name, "");
  }

  function changedFlow(result: FlowWriteView): FlowWriteView {
    if (result.ok) {
      try {
        orca.panels.post("changed", { runs: [] });
      } catch {
        // No panel open.
      }
    }
    return result;
  }

  async function projects(): Promise<ProjectView[]> {
    const [list, workspaces] = await Promise.all([localProjects(adapter), adapter.listWorkspaces().catch(() => [])]);
    const views: ProjectView[] = [];
    for (const project of list) {
      // Team files come from the project's main checkout.
      const root = workspaces.find((workspace) => workspace.projectId === project.id && workspace.path === project.path)?.path ?? project.path;
      const files = await teamFiles(root);
      views.push({ id: project.id, name: project.name, path: project.path, kind: project.kind, hostId: project.hostId, teams: files.map((file) => ({ file: file.file, title: file.title, errors: file.errors, mode: file.team?.mode ?? null })) });
    }
    return views;
  }

  /** Agent states by workspace from Orca, at most every 10 s per workspace; a restarted worker has none yet. */
  const refreshedAt = new Map<string, number>();
  async function refreshStates(workspaces: { id: string; path: string }[]): Promise<void> {
    const wanted = new Set<string>();
    for (const lead of store.leads().filter((entry) => !entry.endedAt)) {
      const row = workspaces.find((entry) => entry.path === lead.path);
      if (row) wanted.add(row.id);
      if (!lead.workspaceId && row) await store.patchLead(lead.terminalId, { workspaceId: row.id });
    }
    await Promise.all([...wanted].filter((id) => Date.now() - (refreshedAt.get(id) ?? 0) > 10_000).map(async (id) => {
      refreshedAt.set(id, Date.now());
      for (const row of await adapter.listAgents(id)) {
        if (!row.terminalId) continue;
        const was = adapter.agents.get(row.terminalId);
        if (!was || Date.now() - was.at > 10_000) adapter.agents.set(row.terminalId, { ...(was ?? {}), ...row, terminalId: row.terminalId, workspaceId: was?.workspaceId ?? id, at: Date.now() });
      }
    }));
  }

  /** Fills in states no event reported yet, for the sessions the panel shows. */
  async function probeStates(): Promise<void> {
    const terminals = [...store.leads().filter((lead) => !lead.endedAt).map((lead) => lead.terminalId), ...store.members().filter((member) => !store.lead(member.leadTerminalId)?.endedAt).map((member) => member.terminalId)];
    const probed = await Promise.all(terminals.filter((id) => !adapter.stateOf(id)).slice(0, 12).map(async (id) => [id, await adapter.probeState(id)] as const));
    probeCache = new Map(probed);
  }
  let probeCache = new Map<string, string | null>();
  const liveState = (terminalId: string) => adapter.stateOf(terminalId) ?? probeCache.get(terminalId) ?? null;

  async function state(): Promise<AppState> {
    await store.load();
    const settings = await deps.settings();
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    await refreshStates(workspaces).catch(() => undefined);
    await probeStates().catch(() => undefined);
    const projectList = await projects();
    const { context, focusedId, focusedPath, focusedProject, focusedProjectId } = await focusedProjectInfo(adapter, workspaces, projectList);
    const agents = focusedId ? await adapter.listAgents(focusedId) : [];
    for (const row of agents) if (row.terminalId && !adapter.agents.has(row.terminalId)) adapter.agents.set(row.terminalId, { ...row, terminalId: row.terminalId, workspaceId: focusedId, at: Date.now() });
    const resolved = resolveProjects(store.leads(), workspaces).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const recent = resolved.slice(0, 40);
    const recentIds = new Set(recent.map((lead) => lead.terminalId));
    const focusedLeads = focusedProjectId ? resolved.filter((lead) => lead.projectId === focusedProjectId && !recentIds.has(lead.terminalId)).slice(0, 40) : [];
    const describe = runDescriptions();
    const picked = [...recent, ...focusedLeads];
    const inFocusPath = (lead: { path: string }) => (focusedPath ? lead.path === focusedPath : false);
    // The panel shows one session in full; the rest of the list needs a title, a state and a flow sketch.
    const order = [...picked].sort((a, b) => Number(inFocusPath(b)) - Number(inFocusPath(a)) || Number(!!a.endedAt) - Number(!!b.endedAt) || b.createdAt.localeCompare(a.createdAt));
    const fullIds = new Set(order.slice(0, FULL_SESSIONS).map((lead) => lead.terminalId));
    const leads = await Promise.all(picked.map((lead) => leadView({ ...deps, live: liveState }, lead, describe, fullIds.has(lead.terminalId) ? "full" : "compact")));
    const inFocus = (lead: LeadView) => (focusedPath ? lead.path === focusedPath : false);
    leads.sort((a, b) => Number(inFocus(b)) - Number(inFocus(a)) || Number(a.ended) - Number(b.ended) || b.createdAt.localeCompare(a.createdAt));
    return fitState({
      focused: context ? {
        workspaceId: focusedId,
        name: context.displayName,
        branch: context.branch,
        path: focusedPath,
        projectId: focusedProjectId,
        projectPath: focusedProject?.path ?? null,
        projectName: focusedProject?.name ?? null,
        projectKind: focusedProject?.kind ?? null,
        agents: agents.filter((row) => row.terminalId).map((row) => ({ terminalId: row.terminalId!, title: row.title, agent: row.agent, state: row.state, role: store.lead(row.terminalId) ? "lead" : store.member(row.terminalId) ? "member" : null })),
      } : null,
      leads,
      planners: store.planners().filter((job) => job.root === focusedPath).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 5),
      projects: projectList,
      presets: await readPresets(orca),
      settings,
      pluginReady: { cli: adapter.cliPath !== null, problems: deps.problems() },
    });
  }

  /** Refuses a workspace in WSL: the plugin leaves its agents' launches alone, so they have no `agent-team`. */
  function notInWsl(path: string | null | undefined): void {
    if ((deps.platform ?? process.platform) === "win32" && isWslPath(path)) throw new Error("Agent teams can't run in a WSL workspace yet: its agents can't reach the plugin. Pick a Windows workspace.");
  }

  /** Starts a lead in a workspace (existing, or a new worktree of a project) on a team, with the user's request. */
  async function start(input: StartInput): Promise<{ terminalId: string; workspaceId: string | null; path: string }> {
    // Where the lead will run: a new worktree of the project, else the workspace (or the project) named.
    notInWsl(input.newWorkspace && input.projectPath ? input.projectPath : (input.workspacePath ?? input.projectPath));
    const picked = await resolveTeam(input.team);
    const team = picked.team;
    const source = picked.source;
    const override = input.mode && isTeamMode(input.mode) && input.mode !== team.mode ? input.mode : null;
    const launchId = newLaunchId();
    const sourceLabel = source.kind === "file" ? source.file : source.kind === "preset" ? `the preset "${teamTitle(team)}"` : "the team chosen at start";
    const prompt = P.leadStartPrompt(team, sourceLabel, input.request, input.brief);
    const systemPrompt = P.orchestratorPrompt(team, sourceLabel);
    const chatMarked = `${P.chatNote(adapter.teamBin)}\n\n${prompt}`;
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const projectPath = input.newWorkspace ? input.projectPath : (input.workspacePath ?? input.projectPath);
    let projectId = workspaces.find((row) => row.path === projectPath)?.projectId ?? null;
    if (!projectId && input.newWorkspace && input.projectPath) {
      const projects = await orca.host.call<{ projects: { id: string; path: string; hostId: string }[] }>("project.list", {}).catch(() => ({ projects: [] }));
      projectId = projects.projects?.find((project) => project.hostId === "local" && project.path === input.projectPath)?.id ?? null;
    }
    const base = { projectId, projectName: "", source, team, mode: override, locked: null, roles: [], brief: input.brief ?? null };
    const wanted = surfaceOf(team.lead);
    const model = team.lead.model && team.lead.agent === "pi" ? await resolveModel(team.lead.model) : team.lead.model;
    const terminalPrompt = `[conductor:${launchId}]\n${prompt}`;
    const marked = wanted === "chat" ? chatMarked : terminalPrompt;
    if (input.newWorkspace && input.projectPath) {
      await store.addLaunch({ id: launchId, kind: "lead", prompt, systemPrompt, lead: { ...base, workspaceId: null, path: "" }, createdAt: new Date().toISOString() });
      const made = await adapter.createWorkspace({ projectPath: input.projectPath, name: input.newWorkspace.name, baseBranch: input.newWorkspace.baseBranch, agent: team.lead.agent, model, effort: team.lead.effort, prompt: marked, chatPrompt: chatMarked, surface: wanted }).catch(async (error: unknown) => {
        if (!(error instanceof LaunchRefused) || wanted !== "chat") throw error;
        return adapter.createWorkspace({ projectPath: input.projectPath!, name: input.newWorkspace!.name, baseBranch: input.newWorkspace!.baseBranch, agent: team.lead.agent, model, effort: team.lead.effort, prompt: `[conductor:${launchId}]\n${prompt}`, chatPrompt: chatMarked, surface: "terminal" });
      });
      await noteLaunchAdjustment(adapter, team.lead.agent, made.note);
      await store.updateIndex((index) => {
        const lead = index.leads[made.terminalId];
        index.leads[made.terminalId] = { ...(lead ?? { ...base, terminalId: made.terminalId, agentSessionId: null, createdAt: new Date().toISOString(), endedAt: null }), workspaceId: lead?.workspaceId ?? made.workspaceId, path: made.path, projectId: lead?.projectId ?? projectId, projectName: baseName(input.projectPath!) } as LeadSession;
      });
      return { terminalId: made.terminalId, workspaceId: made.workspaceId, path: made.path };
    }
    const path = input.workspacePath ?? input.projectPath;
    if (!path) throw new Error("Pick a workspace or a project.");
    await store.addLaunch({ id: launchId, kind: "lead", prompt, systemPrompt, lead: { ...base, workspaceId: null, path }, createdAt: new Date().toISOString() });
    const { terminalId } = await launchLead(adapter, { path, team, model, focus: true, prompt: marked, chatPrompt: chatMarked,
      ...(input.brief ? { terminalFallbackPrompt: terminalPrompt } : {}) });
    await store.updateIndex((index) => {
      const lead = index.leads[terminalId];
      index.leads[terminalId] = { ...(lead ?? { ...base, terminalId, workspaceId: null, agentSessionId: null, createdAt: new Date().toISOString(), endedAt: null }), path, projectId: lead?.projectId ?? projectId, projectName: baseName(path) } as LeadSession;
    });
    return { terminalId, workspaceId: store.lead(terminalId)?.workspaceId ?? null, path };
  }

  /** Makes an agent already running in the focused workspace a team's lead. */
  async function adopt(input: { terminalId: string; workspaceId: string | null; path: string; team: StartInput["team"]; mode?: TeamMode }): Promise<{ ok: true }> {
    notInWsl(input.path);
    const picked = await resolveTeam(input.team);
    const team = picked.team;
    const override = input.mode && input.mode !== team.mode ? input.mode : null;
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const workspace = input.workspaceId ? workspaces.find((row) => row.id === input.workspaceId) : workspaces.find((row) => row.path === input.path);
    await store.setLead({ terminalId: input.terminalId, workspaceId: input.workspaceId, path: input.path, projectId: workspace?.projectId ?? null, projectName: baseName(input.path), source: picked.source, team, mode: override, locked: null, roles: [], brief: null, agentSessionId: null, createdAt: new Date().toISOString(), endedAt: null });
    const label = picked.source.kind === "file" ? picked.source.file : `the team "${teamTitle(team)}"`;
    const sent = await adapter.sendIfIdle(input.terminalId, P.leadStartPrompt(team, label, ""));
    if (!sent) await adapter.send(input.terminalId, P.leadStartPrompt(team, label, ""));
    return { ok: true };
  }

  async function resolveTeam(choice: StartInput["team"]): Promise<{ team: Team; source: TeamSource }> {
    if (choice.kind === "file") {
      const found = (await teamFiles(choice.root)).find((entry) => entry.file === choice.file);
      if (!found?.team) throw new Error(`The team file ${choice.file} could not be read.`);
      return { team: found.team, source: { kind: "file", file: choice.file } };
    }
    if (choice.kind === "preset") {
      const preset = (await readPresets(orca)).find((entry) => entry.id === choice.presetId);
      if (!preset) throw new Error("The preset was not found.");
      return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: { kind: "preset", presetId: preset.id } };
    }
    const checked = checkTeam(choice.team);
    if (!checked.ok) throw new Error(checked.errors.join("\n"));
    return { team: checked.team, source: { kind: "inline" } };
  }

  async function setMode(input: { terminalId: string; mode: TeamMode }): Promise<{ ok: boolean; error?: string; notified?: boolean }> {
    const lead = store.lead(input.terminalId);
    if (!lead) return { ok: false, error: "That session is gone." };
    if (lead.locked) return { ok: false, error: `This session is locked to ${lead.locked} mode.` };
    const { team } = await teamOfLead(orca, lead);
    const next = input.mode === team.mode ? null : input.mode;
    await store.setSessionMode(input.terminalId, next);
    const notified = await adapter.sendIfIdle(input.terminalId, P.modeChangedPrompt(next, team.mode));
    return { ok: true, notified };
  }

  async function confirmBrief(input: { terminalId: string }): Promise<{ ok: boolean; notified: boolean }> {
    const lead = store.lead(input.terminalId);
    if (!lead?.brief || lead.factory) return { ok: false, notified: false };
    let confirmed = false;
    await store.updateIndex((index) => {
      const current = index.leads[input.terminalId];
      if (!current?.brief || current.factory) return;
      index.leads[input.terminalId] = { ...current, brief: { ...current.brief, confirmedBy: "panel" } };
      confirmed = true;
    });
    if (!confirmed) return { ok: false, notified: false };
    const text = `${PLUGIN_MESSAGE_PREFIX} The user confirmed the brief and task plan in the Conductor panel. Run agent-team kickoff now, with userConfirmation "confirmed in panel".`;
    const notified = await adapter.send(input.terminalId, text);
    return { ok: true, notified };
  }

  async function openReport(input: { runId: string }): Promise<{ ok: boolean; error?: string }> {
    const run = store.get(input.runId) ?? await store.readArchived(input.runId);
    const lead = run ? store.lead(run.leadAgentId) : undefined;
    if (!run || !lead) return { ok: false, error: "The run was not found." };
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    let root = lead.path;
    let ids: string[];
    if (existsSync(lead.path)) {
      ids = [...new Set([workspaces.find((row) => row.path === lead.path)?.id, lead.workspaceId].filter((id): id is string => !!id))];
    } else {
      // The lead's folder is gone (a worktree removed after a merge): the run is still in the store, so open its report in
      // the repo's main checkout when Orca knows it, else in the focused workspace.
      const fallback = await reportFallback(lead, workspaces);
      if (!fallback) return { ok: false, error: "This run's workspace no longer exists." };
      root = fallback.path;
      ids = [fallback.id];
    }
    const file = await runReportFile(root, run.id);
    for (const workspaceId of ids) {
      try {
        await adapter.openFile(workspaceId, file);
        return { ok: true };
      } catch {
        // Try the next id form.
      }
    }
    return { ok: false, error: "Orca could not open the run report." };
  }

  /**
   * Where a report opens when the lead's own folder is gone: the main worktree of the lead's project, else the focused
   * workspace when it belongs to that project; null otherwise, so a report link never lands in another repo.
   */
  async function reportFallback(lead: LeadSession, workspaces: WorkspaceRow[]): Promise<{ id: string; path: string } | null> {
    const projectId = lead.projectId ?? workspaceProjectId(lead.workspaceId);
    const sameProject = (row: WorkspaceRow) => (projectId ? row.projectId === projectId : !!lead.projectName && row.project === lead.projectName);
    const live = (workspaces ?? []).filter((row) => row.path !== lead.path && existsSync(row.path) && sameProject(row));
    const main = live.find((row) => row.isMainWorktree === true) ?? live.find((row) => row.kind === "folder") ?? live.find((row) => row.branch === "main" || row.branch === "master");
    if (main) return { id: main.id, path: main.path };
    const focused = await adapter.focusedWorkspace().catch(() => null);
    const row = focused?.workspaceId ? live.find((entry) => entry.id === focused.workspaceId) : undefined;
    return row ? { id: row.id, path: row.path } : null;
  }

  /** Opens a file of the checkout at `root` in Orca (a team file opens in the team editor). */
  async function openFileAt(root: string, file: string): Promise<{ ok: boolean; error?: string }> {
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const row = workspaces.find((entry) => entry.path === root);
    if (!row) return { ok: false, error: "That checkout is not a workspace in Orca." };
    try {
      await adapter.openFile(row.id, file);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function openWorktree({ workspaceId, path }: { workspaceId?: string; path: string }): Promise<{ ok: true } | { ok: false; error: string }> {
    const id = workspaceId ?? (await adapter.listWorkspaces().catch(() => [])).find((row) => row.path === path)?.id;
    if (!id) return { ok: false, error: "That checkout is not a workspace in Orca." };
    try {
      await adapter.openFile(id, "README.md");
      return { ok: true };
    } catch {
      try {
        await adapter.openFile(id, "package.json");
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }

  async function approvalRecords(selector: ApprovalSelector = {}, matches?: (record: ApprovalRecord) => boolean): Promise<ApprovalView[]> {
    const { allProjects, projectId, workspacePath } = selector;
    if (allProjects !== undefined && typeof allProjects !== "boolean") throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    if (allProjects && (projectId !== undefined || workspacePath !== undefined)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    if (!deps.approvals) throw new ApprovalError("APPROVAL_UNREADABLE");
    const project = allProjects ? null : await approvalWorkspace(adapter, { projectId, workspacePath });
    const records = (await deps.approvals.readApprovalRecords()).filter((record) =>
      (!project || record.scope.repo === project.projectId) && (!matches || matches(record)),
    );
    const roots = new Map<string, Promise<string>>();
    const now = Date.now();
    return Promise.all(records.map(async (record) => {
      const state = approvalState(record, now);
      if (state !== "granted" || record.kind === "brief") return approvalView(record, state);
      if (record.kind === "gate") {
        const item = await workItems.get(record.scope.itemId);
        const visit = item?.projectId === record.scope.repo && item.status !== "shipped" && item.status !== "ended" ? currentVisit(item) : null;
        const openVisitAt = visit?.stage === record.scope.blockId ? visit.at : null;
        return approvalView(record, approvalState(record, now, { openVisitAt }));
      }
      let root = project ? Promise.resolve(project.root) : roots.get(record.scope.repo);
      if (!root) {
        root = approvalWorkspace(adapter, { projectId: record.scope.repo }).then((resolved) => resolved.root);
        roots.set(record.scope.repo, root);
      }
      const planDigest = await root.then((path) => readPlanDigest(path, record.scope.planPath)).catch(() => null);
      return approvalView(record, approvalState(record, now, { planDigest }));
    }));
  }

  async function openApprovalLink(input: OpenApprovalLink): Promise<OpenApprovalLinkResult> {
    const parsed = approvalLinkInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "unsupported", message: "Invalid approval link." };
    const { cardId, revision, kind, ...selector } = parsed.data;
    try {
      const source = await approvalReads.resolve(selector, cardId);
      if (!source) return { ok: false, error: "gone", message: "This approval card is not waiting in the selected projects." };
      const { card } = source;
      if (card.revision !== revision) return { ok: false, error: "stale", message: "This approval card changed. Review it again." };
      if (!card.links.some((link) => link.kind === kind)) return { ok: false, error: "unsupported", message: "This link is not available on the card." };
      if (kind === "item" && "item" in source) return { ok: true, target: { kind: "item", itemId: source.item.id } };
      if (kind === "run" && card.run) return { ok: true, target: { kind: "run", runId: card.run.id } };
      if (kind === "lead" && "lead" in source) {
        await orca.host.call("terminal.focus", { terminalId: source.lead.terminalId });
        return { ok: true };
      }
      const opened = kind === "plan" && source.planRoot && card.plan ? await openFileAt(source.planRoot, card.plan.path)
        : kind === "run-report" && card.run ? await openReport({ runId: card.run.id }) : null;
      if (opened) return opened.ok ? { ok: true } : { ok: false, error: "host-failed", message: opened.error ?? "Orca could not open the link." };
      return { ok: false, error: "unsupported", message: "The link target is not available." };
    } catch (error) {
      return { ok: false, error: "host-failed", message: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    state,
    approvals: approvalReads.read,
    openApprovalLink,
    openWorktree,
    factorySummary: async (selector: ApprovalSelector = {}) => {
      const context = await approvalReads.context(selector);
      const queue = await approvalReads.readResolved(context, { limit: 1, comingUpLimit: 0 });
      return buildFactorySummary(context, context.scope.projectId || context.scope.allProjects ? await workItems.all() : [], queue, {
        events: eventLog, installedHandoffs: deps.installedHandoffs, engineProblems: (ids) => deps.projectProblems?.list(ids) ?? [],
        settings: async (id) => {
          const project = context.projects.find((project) => project.id === id);
          if (!project) return null;
          const result = await readFactorySettings(project.path);
          if (!result.ok) throw new Error(result.error.message);
          return result.settings;
        },
      });
    },
    panelScope: async ({ allProjects }: { allProjects?: boolean } = {}): Promise<boolean> => {
      if (allProjects === undefined) return (await orca.storage.get("panel.allProjects")) === true;
      if (typeof allProjects !== "boolean") throw new Error("allProjects must be a boolean.");
      await orca.storage.set("panel.allProjects", allProjects);
      return allProjects;
    },
    openTeamFile: async ({ root, file }: { root: string; file: string }) => openFileAt(root, file),
    /** Starts a planner agent that reads the project and writes a team file, opened in the team editor when done. */
    planTeam: async ({ root, goal, name, agent, model }: { root: string; goal: string; name: string; agent?: string; model?: string }) => {
      notInWsl(root);
      let file = `${TEAMS_DIR}/${teamFileName(name || "team")}`;
      for (let index = 2; existsSync(join(root, file)); index += 1) file = `${TEAMS_DIR}/${teamFileName(`${name || "team"}-${index}`)}`;
      const launchId = newLaunchId();
      const prompt = plannerPrompt(goal, file, (await adapter.installedAgents()) ?? KNOWN_AGENTS);
      await store.addLaunch({ id: launchId, kind: "planner", prompt, systemPrompt: "", planner: { root, file, goal }, createdAt: new Date().toISOString() });
      const { terminalId } = await adapter.launch({ path: root, agent: agent || "claude", model, prompt: `[conductor:${launchId}]\n${prompt}`, focus: false });
      if (!store.planner(terminalId)) await store.setPlanner({ terminalId, root, file, goal, status: "planning", errors: [], startedAt: new Date().toISOString(), endedAt: null });
      return { terminalId, file };
    },
    createTeam: async ({ root, name, presetId }: { root: string; name: string; presetId?: string }) => {
      const preset = presetId ? (await readPresets(orca)).find((entry) => entry.id === presetId) : undefined;
      const team: Team = preset ? { ...structuredClone(preset.team), name: name.trim() || teamTitle(preset.team), preset: { id: preset.id, name: teamTitle(preset.team) } } : blankTeam(name.trim());
      const slug = preset && PRESET_TEAM_IDS.includes(preset.id) ? preset.id : undefined;
      const file = await saveTeamFile(root, team, { slug });
      const opened = await openFileAt(root, file);
      return { file, opened: opened.ok, error: opened.error };
    },
    session: async ({ terminalId }: { terminalId: string }) => {
      const lead = store.lead(terminalId);
      if (!lead) return null;
      const workspaces = lead.projectId == null ? await adapter.listWorkspaces().catch(() => []) : [];
      return leadView({ ...deps, live: liveState }, resolveProjects([lead], workspaces)[0], runDescriptions());
    },
    runDetail: async ({ runId }: { runId: string }) => {
      await store.load();
      const run = store.get(runId);
      if (run) return detailView(run, deps, false, await runDescriptions()(run));
      const archived = await store.readArchived(runId);
      return archived ? detailView(archived, deps, true, await runDescriptions()(archived)) : null;
    },
    leadRuns: async ({ terminalId }: { terminalId: string }) => {
      const describe = runDescriptions();
      const runs = store.allRuns().filter((run) => run.leadAgentId === terminalId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return Promise.all(runs.map(async (run) => runView(run, (agentId) => store.member(agentId), await describe(run))));
    },
    archivedRuns: async ({ projectPath }: { projectPath?: string } = {}): Promise<ArchivedRunView[]> => store.archivedRuns(projectPath),
    factorySettings: async (selector: ProjectSelector = {}): Promise<FactorySettingsView> => {
      const project = await factoryRoot(adapter, selector);
      return project.ok ? settingsView(project, await readFactorySettings(project.root)) : project;
    },
    factoryStatus: (selector: ProjectSelector = {}) => factoryControl(selector),
    pause: (selector: ProjectSelector = {}) => factoryControl(selector, true),
    saveFactorySettings: (input: ProjectSelector & { settings: unknown; expectedRevision: string }, ownerContext?: unknown): Promise<FactorySettingsView> => {
      const { settings, expectedRevision } = input;
      return writeSettings(input, "saveFactorySettings", { settings, expectedRevision }, ownerContext, (root, options) =>
        typeof expectedRevision === "string" && expectedRevision
          ? saveFactorySettings(root, settings, { ...options, expectedRevision })
          : Promise.resolve({ ok: false, error: { code: "stale_revision", path: join(root, PROJECT_DIR, "factory.json"), message: "Read the factory settings revision before saving." } }));
    },
    routing: async ({ allProjects, ...selector }: ProjectSelector & { allProjects?: boolean } = {}): Promise<RoutesByProject> => {
      if (allProjects !== undefined && typeof allProjects !== "boolean") return routingFailure("invalid_selector", "Select one project or all projects.");
      if (!allProjects) {
        const project = await factoryRoot(adapter, selector);
        return project.ok ? projectRouting(project) : project;
      }
      if (selector.projectId !== undefined || selector.workspacePath !== undefined) return routingFailure("invalid_selector", "Select one project or all projects.");
      const listed = await orca.host.call<{ projects: { id: string; path: string | null; hostId: string; hidden?: boolean }[] }>("project.list", {}).catch(() => null);
      if (!listed) return routingFailure("host_failed", "Could not read the projects from the Orca host.");
      const reads = listed.projects.flatMap(({ id, path, hostId, hidden }) => hostId === "local" && !hidden && path && isAbsolute(path)
        ? [projectRouting({ ok: true, projectId: id, root: path }).then((view) => ({ ...view, projectId: id }))] : []);
      return { ok: true, projects: await Promise.all(reads) };
    },
    routingTest: async (input: ProjectSelector & { kind?: string; labels?: string[]; files?: string[] } = {}): Promise<RoutingTestView> => {
      const facts = routingFacts.safeParse(input);
      if (!facts.success) return routingFailure("invalid_input", "Use a valid item kind and lists of labels and files.");
      const project = await factoryRoot(adapter, input);
      if (!project.ok) return project;
      return readRouting(project, async (routing) => ({ ok: true, projectId: project.projectId, outcome: await routing.test(project, facts.data) }));
    },
    routeTargets: async (input: ProjectSelector & { itemId?: string } = {}): Promise<RouteTargetsView> => {
      const project = await factoryRoot(adapter, input);
      if (!project.ok) return project;
      const snapshot = input.itemId === undefined ? undefined : await workItems.routeSnapshot(input.itemId);
      if (input.itemId !== undefined && snapshot?.item.projectId !== project.projectId) return routingFailure("not_found", "Work item was not found in this project.");
      return readRouting(project, async (routing) => ({
        ok: true, projectId: project.projectId, options: await routing.targets(project),
        ...(snapshot && { item: { expectedRevision: snapshot.revision, expectedVisit: snapshot.visit } }),
      }));
    },
    routeItem: async (_input: OwnerRouteInput): Promise<RoutingFailure> =>
      routingFailure("owner_unverified", "Route overrides require the verified owner action in the Conductor panel or an interactive owner terminal."),
    routingAdd: (input: ProjectSelector & { rule: unknown }, ownerContext?: unknown) =>
      writeRouting(input, { action: "add", rule: input.rule }, ownerContext),
    routingRemove: (input: ProjectSelector & { id: string }, ownerContext?: unknown) =>
      writeRouting(input, { action: "remove", id: input.id }, ownerContext),
    routingMove: (input: ProjectSelector & { id: string; toIndex: number }, ownerContext?: unknown) =>
      writeRouting(input, { action: "move", id: input.id, toIndex: input.toIndex }, ownerContext),
    flows: async (selector: ProjectSelector = {}): Promise<FlowsView> => {
      const project = await factoryRoot(adapter, selector);
      return project.ok ? listWorkstreamFlows(project, flowTeamResolver(project.root)) : project;
    },
    workstreams: async ({ allProjects, ...selector }: WorkstreamsSelector = {}): Promise<WorkstreamsView> => {
      if ((allProjects !== undefined && typeof allProjects !== "boolean") || (allProjects && (selector.projectId !== undefined || selector.workspacePath !== undefined))) {
        throw new Error("Select one project or all projects.");
      }
      const selected = allProjects ? null : await factoryRoot(adapter, selector);
      if (selected && !selected.ok) throw new Error(selected.error.message);
      const { projects } = await orca.host.call<{ projects: { id: string; path: string | null; name?: string; hostId: string; hidden?: boolean }[] }>("project.list", {});
      const readers = selected?.ok ? [{ ...selected, projectName: projects.find(({ id }) => id === selected.projectId)?.name || baseName(selected.root) }]
        : projects.flatMap(({ id, path, hostId, name, hidden }) => hostId === "local" && !hidden && path && isAbsolute(path)
          ? [{ ok: true as const, projectId: id, root: path, projectName: name || baseName(path) }] : []);
      if (!readers.length) return { workstreams: [], teams: [] };
      await store.load();
      const [items, presets] = await Promise.all([workItems.all(), readPresets(orca)]);
      const runs = store.allRuns();
      const views = await Promise.all(readers.map((project) => readWorkstreams(project, { items, runs, presets, eventLog })));
      return { workstreams: views.flatMap((view) => view.workstreams), teams: views.flatMap((view) => view.teams) };
    },
    saveFlow: async (input: ProjectSelector & { id: string; flow: unknown }, ownerContext?: unknown): Promise<FlowWriteView> => {
      const project = await factoryRoot(adapter, input);
      if (!project.ok) return project;
      const { id, flow } = input;
      if (ownerContext === undefined || !await deps.authorizeFactoryWrite?.({ ...project, action: "saveFlow", payload: { id, flow } }, ownerContext)) {
        return { ok: false, error: { code: "owner_unverified", path: project.root, message: "Only the verified owner can save a workstream." } };
      }
      return changedFlow(await saveWorkstreamFlow(project, id, flow, flowTeamResolver(project.root)));
    },
    installFlowPreset: async (input: ProjectSelector & { preset: string; id?: string }): Promise<FlowWriteView> => {
      const project = await factoryRoot(adapter, input);
      if (!project.ok) return project;
      return changedFlow(await installFlowPreset(project, input.preset, input.id, flowTeamResolver(project.root)));
    },
    ...(deps.intake ?? unavailableIntake),
    items: async ({ status, kind, projectPath, projectId, limit = 50 }: ItemsQuery = {}): Promise<WorkItemSummary[]> => {
      validateLimit(limit);
      if (status !== undefined && !WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid status.");
      if (kind !== undefined && !WORK_ITEM_KINDS.includes(kind)) throw new Error("Invalid kind.");
      if (projectPath !== undefined && typeof projectPath !== "string") throw new Error("projectPath must be a string.");
      if (projectId !== undefined && (typeof projectId !== "string" || projectId.length === 0)) throw new Error("projectId must be a non-empty string.");
      const matches: WorkItemSummary[] = [];
      const project = projectViews();
      for (const item of await workItems.all()) {
        if (status !== undefined && item.status !== status) continue;
        if (kind !== undefined && item.kind !== kind) continue;
        if (projectPath !== undefined && item.projectPath !== projectPath) continue;
        if (projectId !== undefined && item.projectId !== projectId) continue;
        const { id, title, projectName, workspaceId, labels, goesTo, updatedAt } = item;
        const flow = projectItemFlow(item, item.flow && item.projectId ? await project(item.projectId) : null);
        matches.push({ id, label: itemLabel(item), title, kind: item.kind, status: item.status, ...itemProgress(item), projectName, projectId: item.projectId, workspaceId, labels, goesTo, flow, updatedAt });
        if (matches.length === limit) break;
      }
      return matches;
    },
    item: async (input: { id: string }): Promise<WorkItemView | null> => {
      if (!isWorkItemId(input?.id)) throw new Error("Invalid work item id.");
      const item = await workItems.get(input.id);
      if (!item) return null;
      const project = item.flow && item.projectId ? await loadProjectView(item.projectId) : null;
      return { ...item, ...itemProgress(item), flow: projectItemFlow(item, project) };
    },
    approvalRecords: (selector: ApprovalSelector = {}) => approvalRecords(selector),
    approvalFor: async (input: ApprovalLookup): Promise<ApprovalView | null> => {
      if (!input || input.allProjects) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      const records = await approvalRecords(input, (record) => "planPath" in input
        ? record.kind === "plan" && record.scope.planPath === input.planPath && record.scope.phase === input.phase
        : record.kind === "gate" && record.scope.itemId === input.itemId && record.scope.blockId === input.blockId && record.scope.visitAt === input.visitAt);
      return records[0] ?? null;
    },
    events: async ({ limit = 50, before, itemId, runId, kind, scope, since }: EventsQuery = {}): Promise<FactoryEventPage> => {
      validateLimit(limit);
      if (before !== undefined && (typeof before !== "string" || !EVENT_ID.test(before))) throw new Error("Invalid before cursor.");
      if (itemId !== undefined && typeof itemId !== "string") throw new Error("itemId must be a string.");
      if (runId !== undefined && typeof runId !== "string") throw new Error("runId must be a string.");
      if (kind !== undefined && (!Array.isArray(kind) || kind.some((entry) => !FACTORY_EVENT_KINDS.includes(entry)))) throw new Error("Invalid kind filter.");
      return eventLog.list({ limit, before, itemId, runId, kind, scope, since });
    },
    runs: async (query: RunListQuery = {}) => {
      await store.load();
      const leads = store.leads();
      const workspaces = query.scope === "archived" || query.scope === "all" || leads.some((lead) => lead.projectId == null)
        ? await adapter.listWorkspaces().catch(() => []) : [];
      const items = query.waitingOn === "checks" ? new Map((await workItems.all()).map((item) => [item.id, item])) : undefined;
      const page = listRuns(store.allRuns(), store.archivedRuns(), resolveProjects(leads, workspaces), query, workspaces,
        items && ((run) => waitsForChecks(run, items.get(run.itemId ?? ""))));
      const describe = runDescriptions(items);
      await Promise.all(page.entries.map(async (entry) => {
        const run = entry.archived ? await store.readArchived(entry.id) : store.get(entry.id);
        if (!run?.itemId) return;
        const factory = await describe(run);
        if (factory) entry.factory = factory;
      }));
      return page;
    },
    setMode,
    confirmBrief,
    openReport,
    start,
    adopt,
    focus: async ({ terminalId }: { terminalId: string }) => {
      await adapter.focusTerminal(terminalId);
      return { ok: true };
    },
    endSession: async ({ terminalId }: { terminalId: string }) => {
      await store.patchLead(terminalId, { endedAt: new Date().toISOString() });
      return { ok: true };
    },
    nudge: async ({ runId }: { runId: string }) => {
      await advance(runId);
      return { ok: true };
    },
    // An agent's models for the team editor: Orca's own list, else its CLI's, else suggestions. `wait`: when Orca has no
    // list yet, have it list them (as its model picker does when opened), which runs the agent's CLI.
    agentModels: async ({ agent, wait }: { agent: string; wait?: boolean }) =>
      modelChoices(agent, wait === true, { orca: (name, waiting) => orcaModels.list(name, waiting), cli: (name) => adapter.agentModels(name) }),
    /** The agent CLIs this host has, for the editor's suggestions: null when Orca can't list them. */
    installedAgents: async () => adapter.installedAgents(),
    validateTeam: async ({ team }: { team: unknown }) => {
      const checked = checkTeam(team);
      return checked.ok ? { ok: true as const, team: checked.team } : { ok: false as const, errors: checked.errors };
    },
    saveTeam: async ({ root, team, file }: { root: string; team: Team; file?: string }) => ({ file: await saveTeamFile(root, team, { file }) }),
    teamFiles: async ({ root }: { root: string }) => teamFiles(root),
    presets: async () => readPresets(orca),
    savePreset: async ({ preset }: { preset: { id?: string; team: Team } }) => {
      const checked = checkTeam(preset.team);
      if (!checked.ok) return { ok: false as const, errors: checked.errors };
      return mutatePresets(orca, (list) => {
        // Saving a team as a preset again updates the preset of the same name.
        const id = preset.id ?? list.find((item) => teamTitle(item.team).toLowerCase() === teamTitle(checked.team).toLowerCase())?.id ?? newPresetId();
        const entry: Preset = { id, team: checked.team, updatedAt: new Date().toISOString() };
        const presets = list.some((item) => item.id === id) ? list.map((item) => (item.id === id ? entry : item)) : [...list, entry];
        return { result: { ok: true as const, id }, presets };
      });
    },
    /** Saves a preset edited in the team editor: same id, new team; its name must stay unique. */
    updatePreset: async ({ id, team }: { id: string; team: unknown }) => {
      const checked = checkTeam(team);
      if (!checked.ok) return { ok: false as const, errors: checked.errors };
      return mutatePresets<{ ok: true; preset: Preset } | { ok: false; errors: string[] }>(orca, (list) => {
        const preset = list.find((item) => item.id === id);
        if (!preset) return { result: { ok: false, errors: ["preset: no preset has this id"] } };
        const title = teamTitle(checked.team);
        if (list.some((item) => item.id !== id && teamTitle(item.team).toLowerCase() === title.toLowerCase())) {
          return { result: { ok: false, errors: [`name: another preset is also called "${title}"`] } };
        }
        const entry: Preset = { ...preset, team: { ...checked.team, preset: undefined }, updatedAt: new Date().toISOString() };
        return { result: { ok: true, preset: entry }, presets: list.map((item) => (item.id === id ? entry : item)) };
      });
    },
    renamePreset: async ({ id, name }: { id: string; name: string }) => {
      const title = name.trim();
      if (!title) return { ok: false as const, error: "empty" as const };
      return mutatePresets<{ ok: true } | { ok: false; error: "missing" | "taken" }>(orca, (list) => {
        if (!list.some((item) => item.id === id)) return { result: { ok: false, error: "missing" } };
        if (list.some((item) => item.id !== id && teamTitle(item.team).toLowerCase() === title.toLowerCase())) return { result: { ok: false, error: "taken" } };
        const updatedAt = new Date().toISOString();
        const presets = list.map((item) => (item.id === id ? { ...item, team: { ...item.team, name: title }, updatedAt } : item));
        return { result: { ok: true }, presets };
      });
    },
    deletePreset: async ({ id }: { id: string }) => mutatePresets(orca, (list) => {
      const presets = list.filter((item) => item.id !== id);
      return { result: { ok: true }, presets: presets.length === list.length ? undefined : presets };
    }),
  };
}

export type Api = ReturnType<typeof createApi>;
