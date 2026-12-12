// A stand-in for Orca's frame API (window.orca) for the static harnesses: ?run=<id>&theme=dark|light.
// Theme colors are Orca's own (out/renderer client CSS); run fixtures come from dev/fixtures.js, shifted in time so the
// newest event happened a few seconds ago and the diagram shows live flows.
(function () {
  const params = new URLSearchParams(location.search);
  const theme = params.get("theme") || "dark";
  const THEMES = {
    dark: { background: "#0a0a0a", foreground: "#fafafa", card: "#171717", "card-foreground": "#fafafa", popover: "#171717", primary: "#e5e5e5", "primary-foreground": "#171717", secondary: "#262626", "secondary-foreground": "#fafafa", muted: "#262626", "muted-foreground": "#a1a1a1", accent: "#404040", border: "#ffffff12", input: "#ffffff26", ring: "#737373", destructive: "#ff6467", radius: "10px" },
    light: { background: "#ffffff", foreground: "#0a0a0a", card: "#ffffff", "card-foreground": "#0a0a0a", popover: "#ffffff", primary: "#171717", "primary-foreground": "#fafafa", secondary: "#f5f5f5", "secondary-foreground": "#171717", muted: "#f5f5f5", "muted-foreground": "#737373", accent: "#f5f5f5", border: "#e5e5e5", input: "#e5e5e5", ring: "#a1a1a1", destructive: "#e7000b", radius: "10px" },
  };
  window.__setTheme = (name) => {
    document.documentElement.className = name;
    for (const [key, value] of Object.entries(THEMES[name])) document.documentElement.style.setProperty(`--orca-${key}`, value);
  };
  window.__setTheme(theme);

  const fixtures = JSON.parse(JSON.stringify(window.__FIXTURES || {}));
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
  const shift = (value, offset) => {
    if (typeof value === "string") return iso.test(value) ? new Date(Date.parse(value) + offset).toISOString() : value;
    if (Array.isArray(value)) return value.map((entry) => shift(entry, offset));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shift(entry, offset)]));
    return value;
  };
  const ago = Number(params.get("ago") || 6) * 1000;
  for (const [id, run] of Object.entries(fixtures)) {
    if (id.startsWith("outcome-") && run.status === "closed") continue;
    const newest = Math.max(Date.parse(run.updatedAt), ...run.events.map((event) => Date.parse(event.at)));
    fixtures[id] = shift(run, Date.now() - ago - newest);
  }
  const runId = params.get("run") || document.currentScript?.dataset.run || Object.keys(fixtures)[0];
  let stateOf;
  window.__setPanelRun = (project) => { stateOf = project; };
  window.__focused = [];
  let focus = "main";
  let focusChanged = () => {};
  window.__setFocus = (value) => { focus = value; focusChanged(); };

  // Open the panel harness and choose History. Fail-once scenarios recover through its real Retry button.
  const archive = params.get("archive") || "paged";
  const archiveRequests = [];
  window.__archiveRequests = archiveRequests;
  const archiveFixtures = () => {
    const titles = ["Rebrand Ensemble to Conductor", "Dark mode for the settings page", "Retry flaky e2e specs once", "Export the run report as PDF", "Collect evidence from the nightly runs"];
    const outcomes = ["done", "partial", "done", "cancelled", "failed", null];
    const reasons = ["lead-closed", "lead-closed", "lead-closed", "replaced", "lead-gone", null];
    const total = archive === "empty" ? 0 : archive === "workspace-missing" ? 3 : archive === "scope" ? 3 : 128;
    return Array.from({ length: total }, (_, index) => {
      const variant = index % outcomes.length;
      const ended = Date.parse("2026-12-08T16:35:00Z") - index * 37 * 60_000;
      const projectName = archive === "scope" && index === 2 ? "Other" : index === 3 ? "support" : "Conductor";
      const taskTotal = index % 4 + 1;
      const title = titles[index % titles.length];
      return {
        id: `RARC${String(index + 1).padStart(3, "0")}`,
        archived: index >= 2, mode: "team", status: "closed",
        title: index < titles.length ? title : `${title} · run ${index + 1}`,
        outcome: outcomes[variant], outcomeBy: reasons[variant] ? "plugin" : null, endReason: reasons[variant],
        createdAt: new Date(ended - 25 * 60_000).toISOString(),
        updatedAt: new Date(ended).toISOString(), endedAt: reasons[variant] ? new Date(ended).toISOString() : null,
        projectId: archive === "scope" && index === 2 ? "other-project" : "project",
        leadAgentId: "archive-lead", projectName, projectPath: `/project/${projectName.toLowerCase()}`, team: "Settings team",
        tasks: { done: variant === 0 || variant === 2 ? taskTotal : variant === 1 ? 1 : 0, total: taskTotal },
        members: { total: 4, working: 0, attention: 0, failed: 0 },
      };
    });
  };
  let rows;

  // Session tab scenarios: ?session=none (no leads) or ?session=all-ended (ended leads in other worktrees only).
  const session = params.get("session");
  const approval = params.get("approval");
  const sidebar = params.get("sidebar");
  const sidebarFixtures = window.__SIDEBAR_FIXTURES;
  const baseSidebarRows = sidebar ? sidebarFixtures.runs : [];
  const primaryRow = baseSidebarRows.find((row) => row.id === "outcome-active");
  const siblingRow = baseSidebarRows.find((row) => row.id === "sidebar-sibling");
  const otherRow = baseSidebarRows.find((row) => row.id === "sidebar-other");
  const secondRow = primaryRow && { ...primaryRow, id: "sidebar-second-run", title: "Second team's run", leadAgentId: "sidebar-second" };
  const firstFactoryRow = baseSidebarRows.find((row) => row.id === "factory-dark");
  const sidebarRows = baseSidebarRows.filter((row) => {
    if (row.status === "closed") return true;
    if (["runs-none", "shell-stubs", "shell-badges"].includes(sidebar)) return false;
    if (sidebar === "runs-ended-pinned" && row === primaryRow) return false;
    return row !== siblingRow || sidebar === "runs-all";
  });
  if (sidebar === "runs-multi-lead") sidebarRows.push(secondRow);
  if (sidebar === "runs-factory") {
    sidebarRows.push(...Array.from({ length: 51 }, (_, index) => ({
      ...primaryRow, id: `sidebar-cursor-${index + 1}`, title: `Ad hoc run ${index + 1}`,
      leadAgentId: `sidebar-cursor-lead-${index + 1}`,
      createdAt: new Date(Date.parse(primaryRow.createdAt) - (index + 1) * 60_000).toISOString(),
    })));
    sidebarRows.push({
      ...firstFactoryRow, id: "factory-later", title: "#199 Later page factory match", leadAgentId: "factory-later-lead",
      createdAt: "2026-12-08T12:00:00Z",
      factory: { ...firstFactoryRow.factory, itemId: "item-199", itemLabel: "#199", itemTitle: "Later page factory match" },
    });
  }
  if (sidebar === "runs-row-states") {
    sidebarRows.push(
      { ...firstFactoryRow, id: "sidebar-needs", members: { total: 2, working: 1, attention: 1, failed: 0 }, factory: { ...firstFactoryRow.factory, itemId: "item-needs", itemLabel: "#201", itemTitle: "Review keyboard navigation" } },
      { ...firstFactoryRow, id: "sidebar-idle", members: { total: 1, working: 0, attention: 0, failed: 0 }, factory: { ...firstFactoryRow.factory, itemId: "item-idle", itemLabel: "#202", itemTitle: "Review sidebar keyboard shortcuts and navigation when the workspace has a very long name" } },
    );
  }
  let sidebarBadgeRows = [];
  window.__setSidebarBadgeCount = (count) => {
    sidebarBadgeRows = Array.from({ length: count }, (_, index) => ({
      ...primaryRow, id: `sidebar-badge-${index + 1}`, title: `Badge run ${index + 1}`, leadAgentId: `sidebar-badge-lead-${index + 1}`,
    }));
  };
  if (sidebar === "shell-badges") window.__setSidebarBadgeCount(120);
  const sidebarRequests = [];
  const sidebarActions = [];
  window.__runsRequests = sidebarRequests;
  window.__sidebarActions = sidebarActions;
  const sidebarFaults = new Set();
  const launched = [];
  const endedLeads = new Set();
  let confirmed = false;
  const modes = new Map();
  let releaseLaunch;
  window.__releaseSidebarLaunch = () => releaseLaunch?.();
  let releaseState;
  let stateHold;
  window.__holdSidebarState = () => { stateHold = new Promise((resolve) => { releaseState = resolve; }); };
  window.__releaseSidebarState = () => { stateHold = undefined; releaseState?.(); };
  if (sidebar && params.get("state") === "held") window.__holdSidebarState();
  const approvalFixtures = window.__APPROVAL_FIXTURES;
  let phase = approval === "unphased" ? null : approvalFixtures?.pendingBrief.plan.phase;
  // Change the worker's pending scope without delivering the panel's refresh yet.
  window.__advanceApprovalPhase = () => { phase = 2; };
  const changeListeners = new Set();
  let holdApprovalChanges = false;
  const changed = () => {
    if (!holdApprovalChanges) for (const listener of changeListeners) listener({ runs: [] });
  };
  const closedSidebarLeads = new Map();
  const closedRun = (run, endedAt) => ({ ...run, status: "closed", updatedAt: endedAt, endedAt, endReason: "lead-closed", outcome: "done", outcomeBy: "plugin" });
  window.__closeSidebarLead = (terminalId) => {
    const endedAt = new Date().toISOString();
    closedSidebarLeads.set(terminalId, endedAt);
    const index = sidebarRows.findIndex((row) => row.leadAgentId === terminalId && row.status === "active");
    if (index !== -1) {
      const row = sidebarRows[index];
      sidebarRows[index] = { ...closedRun(row, endedAt), members: { ...row.members, working: 0, attention: 0 } };
    }
    changed();
  };
  let grant = approval ? ({
    granted: approvalFixtures.grant,
    expired: { ...approvalFixtures.grant, expiresAt: "2026-12-08T14:01:00Z", state: "expired" },
    stale: { ...approvalFixtures.grant, planDigest: `sha256:${"2".repeat(64)}`, state: "stale" },
    used: { ...approvalFixtures.grant, status: "used", state: "used", usedBy: { kind: "kickoff", runId: "R8B9E410", at: "2026-12-08T14:01:00Z" } },
    undone: { ...approvalFixtures.grant, status: "revoked", state: "revoked" },
  })[approval] ?? null : null;
  // Detached from panel mounts: this namespace models one synthetic worker lifetime.
  const pendingRequests = new Map();
  const workerId = crypto.randomUUID();
  let grantSequence = 0;
  let grantReadHold;
  const approvalRequests = [];
  window.__approvalRequests = approvalRequests;
  window.__approvalWorker = () => ({ workerId, requestIds: [...pendingRequests.keys()] });
  window.__holdApprovalChanges = (hold) => { holdApprovalChanges = hold; };
  window.__holdGrantReads = () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    grantReadHold = { wait, release };
  };
  window.__releaseGrantReads = () => {
    const held = grantReadHold;
    grantReadHold = undefined;
    held?.release();
  };
  const closeGrant = (id) => {
    const pending = pendingRequests.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRequests.delete(id);
    changed();
  };
  // An external terminal opens a synthetic request. Expose identifiers, never the challenge digits.
  window.__requestApproval = ({ action, target, detail, expiresIn = 120_000 } = {}) => {
    const now = Date.now();
    const sample = approvalFixtures.terminalRequest;
    const ordinal = ++grantSequence;
    const requestId = `${sample.requestId}-${workerId}-${ordinal}`;
    const long = approval === "long" || params.get("grant") === "long";
    const request = { ...sample, requestId,
      action: action ?? (long ? "sendBackCard" : sample.action),
      target: target ?? (long ? `docs/plans/${"long-path-".repeat(14)}X.md` : sample.target),
      detail: detail ?? (long ? `Project project\nNote: Recheck  the board.\n  Compare against ${"long-unbroken-note".repeat(14)} before submission.` : sample.detail),
      openedAt: new Date(now).toISOString(), expiresAt: new Date(now + expiresIn).toISOString(),
    };
    if (ordinal > 1) request.code = String(482913 + ordinal - 1).slice(-6);
    pendingRequests.set(requestId, { request, timer: setTimeout(() => closeGrant(requestId), Math.max(0, expiresIn)) });
    changed();
    return requestId;
  };
  const grantScenario = params.get("grant");
  if (["open", "two", "long", "expired"].includes(grantScenario)) {
    window.__requestApproval({ action: "sendBackCard", target: grantScenario === "long" ? undefined : "Dark mode toggle",
      detail: grantScenario === "long" ? undefined : "Project project\nNote: Recheck the board.",
      expiresIn: grantScenario === "expired" ? -1 : grantScenario === "two" ? 30_000 : 120_000 });
    if (grantScenario === "two") window.__requestApproval({ action: "resume", target: "Support", detail: "Project other-project", expiresIn: 70_000 });
  }
  const refusal = (code, error) => ({ ok: false, code, error });
  const approvalsFixtures = window.__APPROVALS_FIXTURES;
  const approvalsScenario = params.get("approvals") ?? "worker:empty";
  const [approvalsFamily, fixtureKey] = approvalsScenario.split(":");
  const scenarioKey = ["filteredUI", "summary"].includes(fixtureKey) ? "factory" : fixtureKey;
  const approvalDataset = approvalsFixtures?.[approvalsFamily]?.[scenarioKey] ?? approvalsFixtures?.worker.empty;
  const fail = params.get("fail");
  const open = params.get("open");
  const droppedCards = new Map();
  const approvalFaults = new Map();
  let lastApproval = approvalDataset?.last ?? null;
  let lastProject = approvalDataset?.scope.projectId;
  let takeover;
  let actionSequence = 0;
  let approvalReadHold;
  window.__setApprovalFault = (kind, fault) => {
    if (fault) approvalFaults.set(kind, fault);
    else approvalFaults.delete(kind);
    changed();
  };
  window.__holdApprovalReads = (kind = "list", id) => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    approvalReadHold = { kind, id, wait, release };
  };
  window.__releaseApprovalReads = () => {
    const held = approvalReadHold;
    approvalReadHold = undefined;
    held?.release();
  };
  const filterOf = (card) => card.kind === "ui-check" ? "ui" : card.kind === "escalation" ? "escalations" : "plans";
  const actionable = (card) => card.actions.some(({ enabled }) => enabled);
  const scopeOf = ({ projectId, allProjects, workspacePath }) => {
    if (workspacePath !== undefined || (allProjects ? projectId !== undefined : !["project", "other-project"].includes(projectId))) {
      throw new Error("fake orca: expected an explicit approvals project selector");
    }
    return { projectId: allProjects ? null : projectId, allProjects: allProjects === true, reason: null };
  };
  const hostProjectId = (id, fixtureProjectId) => id === fixtureProjectId ? "project" : id;
  const cardsFor = (dataset, fixtureProjectId) => {
    let cards = dataset.cards;
    if (open === "long" && cards.length) cards = [{ ...cards[0], title: `${cards[0].title} · ${"Long approval title ".repeat(9).trim()}` }, ...cards.slice(1)];
    if (open === "command" && cards.length) cards = cards.map((card) => card.continuation ? { ...card,
      continuation: { kind: "command", workstream: "development", block: "publish", label: "Development › Publish" },
    } : card);
    if (open === "off-page" || open === "51") {
      const plan = approvalsFixtures.worker.releaseTeam.cards[0];
      cards = Array.from({ length: 51 }, (_, index) => {
        const rank = index + 1;
        const waitingSeconds = 7200 - rank * 60;
        return { ...plan, id: `page-card-${rank}`, revision: `page-revision-${rank}`, title: `Release candidate ${rank}`,
          since: new Date(Date.parse(dataset.at) - waitingSeconds * 1000).toISOString(), waitingSeconds,
        };
      });
    }
    if (open === "alternate-project") {
      const sample = approvalsFixtures.worker.decisionRoute.cards[0];
      cards = [...cards, { ...sample, id: "alternate-project-card", project: { id: "other-project", name: "support", path: "/project/other" } }];
    }
    for (const [id, removed] of droppedCards) {
      cards = removed ? cards.filter((card) => card.id !== id) : cards.some((card) => card.id === id) ? cards : [...cards, approvalsFixtures.worker.factory.cards.find((card) => card.id === id)].filter(Boolean);
    }
    return cards.map((card) => card.project.id === fixtureProjectId ? { ...card, project: { id: "project", name: "web", path: "/project/settings" } } : card);
  };
  const orderCards = (a, b) => a.since.localeCompare(b.since) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const approvalCounts = (cards, counts, memberPlans) => {
    const byKind = Object.fromEntries(Object.keys(counts.byKind).map((kind) => [kind, 0]));
    const byFilter = { all: 0, plans: 0, ui: 0, escalations: 0 };
    const actionableByKind = { ...byKind };
    const actionableByFilter = { ...byFilter };
    let oldestSince = null;
    for (const card of cards) {
      const filter = filterOf(card);
      byKind[card.kind]++;
      byFilter[filter]++;
      byFilter.all++;
      if (!actionable(card)) continue;
      actionableByKind[card.kind]++;
      actionableByFilter[filter]++;
      actionableByFilter.all++;
      oldestSince ??= card.since;
    }
    return { ...counts, byKind, byFilter, actionableByKind, actionableByFilter, oldestSince,
      escalated: byKind.escalation, waitingOnYou: actionableByFilter.all,
      waitingOnLeads: memberPlans.reduce((total, run) => total + run.counts.waiting, 0),
    };
  };
  // Each response is resolved in its original selector before any simulated transport delay.
  const approvalsFor = (query, dataset, fixtureProjectId = approvalsFixtures.projectId) => {
    const scope = scopeOf(query);
    const { cardId, filter = "all", limit = 50, actionableOnly = false, comingUpLimit = 5 } = query;
    const cards = cardsFor(dataset, fixtureProjectId).filter((card) => scope.allProjects || card.project.id === scope.projectId).sort(orderCards);
    const primaryScope = scope.allProjects || scope.projectId === hostProjectId(dataset.scope.projectId, fixtureProjectId);
    const memberPlans = primaryScope ? dataset.memberPlans : [];
    const currentLast = dataset === approvalDataset ? lastApproval : dataset.last;
    const activeProject = dataset === approvalDataset ? lastProject : dataset.scope.projectId;
    return {
      ...dataset, scope, filter, memberPlans,
      cards: cards.filter((card) => (cardId === undefined || card.id === cardId) &&
        (filter === "all" || filterOf(card) === filter) && (!actionableOnly || actionable(card))).slice(0, Math.min(200, Math.max(1, limit))),
      counts: approvalCounts(cards, primaryScope ? dataset.counts : approvalsFixtures.worker.empty.counts, memberPlans),
      last: scope.allProjects || scope.projectId === hostProjectId(activeProject, fixtureProjectId) ? currentLast : null,
      comingUp: primaryScope ? { ...dataset.comingUp, entries: dataset.comingUp.entries.slice(0, comingUpLimit) } : { entries: [], total: 0 },
    };
  };
  const readApprovals = async (input) => {
    const kind = input.cardId ? "lookup" : input.limit === 1 ? "badge" : "list";
    const view = approvalsFor(input, approvalDataset);
    const fault = approvalFaults.get(kind) ?? fail;
    const held = approvalReadHold;
    if (held?.kind === kind && (held.id === undefined || held.id === input.cardId)) await held.wait;
    if (fault === "reject" || fault === `${kind}-error`) throw new Error(`The approval ${kind} did not answer.`);
    if (fault === "wrong-scope" || fault === `${kind}-wrong-scope`) return { ...view, scope: { ...view.scope, allProjects: !view.scope.allProjects } };
    if (fault === "incomplete" || fault === `${kind}-incomplete` || fault === "incomplete-empty") {
      return { ...view, cards: fault === "incomplete-empty" ? [] : view.cards, problems: ["#142: the approval snapshot could not be read."] };
    }
    return view;
  };
  const queueRefusal = (error, message) => ({ ok: false, error, message });
  const queueAction = {
    confirmBriefCard: "confirm-brief", approveCard: "approve", sendBackCard: "send-back", retryCard: "retry", takeOverCard: "take-over",
    answerDecision: (input) => input.answer === "yes" ? "answer-yes" : input.answer === "no" ? "answer-no" : null, routeCard: "route", undoLast: null,
  };
  const exactCard = (input) => {
    const card = approvalsFor({ ...input, filter: "all", limit: 1 }, approvalDataset).cards[0];
    if (!card) return queueRefusal("gone", "This approval card is not waiting in the selected projects.");
    if (card.revision !== input.revision) return queueRefusal("stale", "This approval card changed. Review it again.");
    return { ok: true, card };
  };
  const commitApproval = async (name, input) => {
    const view = approvalsFor(input, approvalDataset);
    const fault = approvalFaults.get("action") ?? fail;
    const messages = {
      stale: "The card changed before this request. Review the refreshed state.",
      gone: "This card is no longer waiting.",
      "note-required": "Send back requires a note.",
      unsupported: "The worker does not support this action.",
      "not-owner": "This panel could not verify the owner.",
      final: "Build already started this block.",
      "grant-failed": "The grant could not be issued.",
      "host-failed": "Orca refused the owner operation.",
      failed: "The worker could not finish the owner operation.",
    };
    if (Object.hasOwn(messages, fault)) return queueRefusal(fault, messages[fault]);
    const held = approvalReadHold;
    if (held?.kind === "action") await held.wait;
    if (name === "undoLast") {
      if (!view.last?.undoable || view.last.actionId !== input.actionId) return queueRefusal("final", "This action is no longer available to undo.");
      droppedCards.set(view.last.cardId, false);
      lastApproval = null;
      changed();
      if (fault === "lost") throw new Error("The response was lost.");
      return { ok: true, message: "Approval undone.", last: null };
    }
    const resolved = exactCard(input);
    if (!resolved.ok) return resolved;
    const { card } = resolved;
    const action = typeof queueAction[name] === "function" ? queueAction[name](input) : queueAction[name];
    if (!card.actions.some(({ name, enabled }) => enabled && name === action)) return queueRefusal("unsupported", "The requested action is not available on this card.");
    if (name === "sendBackCard" && !input.note?.trim()) return queueRefusal("note-required", "Send back requires a note.");
    if (name === "routeCard" && !card.route?.choices.some(({ workstream, block }) =>
      input.destination?.workstream === workstream && input.destination?.block === block)) return queueRefusal("unsupported", "That route is unavailable.");
    droppedCards.set(card.id, true);
    lastProject = card.project.id;
    const undoable = ["approveCard", "sendBackCard"].includes(name);
    const message = {
      confirmBriefCard: "Brief confirmed.", approveCard: "Approval saved.", sendBackCard: "Sent back with your note.",
      retryCard: "Retry requested.", takeOverCard: "You took over the worktree.", answerDecision: "Decision recorded.", routeCard: "Route saved.",
    }[name];
    const fields = name === "takeOverCard" ? {
      worktreePath: card.worktreePath ?? "/project/worktrees/take-over", workspaceId: "take-over-workspace",
    } : {};
    lastApproval = { actionId: `action-${++actionSequence}`, cardId: card.id, at: approvalDataset.at, message,
      undoable, undoUntil: undoable ? "next-block-start" : null, ...fields };
    if (name === "takeOverCard") takeover = fields;
    changed();
    if (fault === "lost") throw new Error("The worker committed the action but the response was lost.");
    return { ok: true, message, last: lastApproval, ...fields,
      ...(name === "confirmBriefCard" && { briefConfirmation: { saved: true, notified: fault !== "brief-partial", started: fault !== "brief-partial" } }),
      ...(name === "takeOverCard" && fault === "cleanup-partial" && { cleanupFailures: ["A member terminal could not be closed."] }),
    };
  };
  const sessionState = () => {
    const focusedPath = "/project/settings";
    const team = { version: 1, name: "Settings team", goal: "", mode: "team", lead: { agent: "claude" }, roles: [], candidates: [] };
    const ended = (index) => ({
      terminalId: `ended-lead-${index}`, workspaceId: `other-${index}`, workspaceName: index === 1 ? "feature-login" : "feature-export", path: `/project/other-${index}`,
      projectId: "project",
      teamTitle: index === 1 ? "Login team" : "Export team", source: "inline", team, configured: "team", override: null, locked: "team", effective: "team",
      state: "done", ended: true, createdAt: new Date(Date.parse("2026-12-08T10:00:00Z") + index * 3_600_000).toISOString(), roles: [], members: [],
      pendingBrief: null, run: null, runCount: 0,
    });
    const focused = focus === "none" ? null : {
      workspaceId: focus, name: focus, branch: "main", path: focus === "main" ? focusedPath : `/project/${focus}`,
      projectId: focus === "other" ? "other-project" : "project", projectPath: focus === "other" ? "/project/other" : focusedPath,
      projectName: focus === "other" ? "Other" : "Settings", projectKind: "git", agents: [],
    };
    const scopedLeads = [1, 2, 3].map((index) => ({
      ...ended(index), terminalId: `lead-${index}`, ended: false, state: "working",
      teamTitle: ["Main team", "Worktree team", "Other team"][index - 1],
      path: [focusedPath, "/project/feature", "/project/other"][index - 1],
      workspaceName: ["main", "feature", "other"][index - 1],
      projectId: index === 3 ? "other-project" : "project",
    }));
    if (approval) {
      const { pendingBrief } = approvalFixtures;
      return {
        focused, leads: approval === "long" ? [] : [{ ...scopedLeads[0], pendingBrief: { ...pendingBrief, plan: { ...pendingBrief.plan, phase } } }],
        planners: [], projects: [{ id: "project", name: "Settings", path: focusedPath, kind: "git" }], presets: [],
        settings: { directive: false, defaultTeam: "" }, pluginReady: { cli: true, problems: [] },
      };
    }
    return {
      focused,
      leads: session === "all-ended" ? [ended(1), ended(2)] : session === "scope" || session === "scope-paged" ? scopedLeads : session === "sibling" ? [scopedLeads[1]] : [],
      planners: [], projects: session === "scope" || session === "scope-paged" || session === "sibling" ? [{ id: "project", name: "Settings", path: focusedPath, kind: "git" }, { id: "other-project", name: "Other", path: "/project/other", kind: "git" }] : [], presets: [], settings: { directive: false, defaultTeam: "" },
      pluginReady: { cli: true, problems: [] },
    };
  };
  const sidebarRun = (row) => {
    const run = row.id === "outcome-active" ? sidebarFixtures.active : fixtures[row.id] ?? fixtures["outcome-active"];
    return { ...run, ...row, itemId: row.factory?.itemId ?? null, tasks: run.tasks, members: run.members };
  };
  const sidebarState = async () => {
    const base = sessionState();
    const focused = sidebar === "runs-no-project" || approvalsScenario === "worker:noFocusedProject" ? null : base.focused;
    const runName = params.get("run") || (sidebar === "runs-ended-pinned" ? "outcome-done" : "outcome-active");
    const row = sidebarRows.find((candidate) => candidate.id === runName);
    const detail = row ? sidebarRun(row) : fixtures[runName];
    const main = base.focused?.projectId === "project" && focus === "main";
    const leads = [];
    if (stateOf && detail) {
      const fixtureLead = stateOf(detail).leads[0];
      const lead = (terminalId, workspaceId, path, title, run, projectId = "project") => {
        const endedAt = closedSidebarLeads.get(terminalId);
        if (run && endedAt) run = { ...closedRun(run, endedAt), derivedOutcome: "done" };
        return {
          ...fixtureLead, terminalId, workspaceId, workspaceName: workspaceId, path, teamTitle: title, projectId, run, runCount: run ? 1 : 0,
          state: run && endedAt ? "done" : fixtureLead.state, team: sidebarTeam, ended: endedLeads.has(terminalId),
          override: modes.get(terminalId) ?? null, effective: modes.get(terminalId) ?? fixtureLead.effective,
        };
      };
      const planFixture = approval && approval !== "long" ? base.leads[0] : null;
      const current = lead(planFixture?.terminalId ?? "sidebar-lead", "main", planFixture?.path ?? "/project/settings", "web",
        planFixture || sidebar === "runs-brief" ? null : fixtureLead.run, planFixture?.projectId ?? "project");
      if (planFixture) {
        current.locked = null;
        current.members = [];
        current.pendingBrief = planFixture.pendingBrief;
      } else if (sidebar === "runs-brief") {
        current.locked = null;
        current.members = [];
        current.pendingBrief = { ...sidebarFixtures.brief, confirmed };
      } else if (params.get("locked") !== "true") current.locked = null;
      if (planFixture || !["runs-none", "runs-no-project", "shell-stubs", "shell-badges"].includes(sidebar)) leads.push(current);
      if (sidebar === "runs-multi-lead") leads.push(lead("sidebar-second", "main", "/project/settings", "Second team", stateOf(sidebarRun(secondRow)).leads[0].run));
      if (sidebar === "runs-all") {
        leads.push(lead("sidebar-sibling", "feature", "/project/feature", "web", stateOf(sidebarRun(siblingRow)).leads[0].run));
        leads.push(lead("sidebar-other", "other", "/project/other", "support", stateOf(sidebarRun(otherRow)).leads[0].run, "other-project"));
      }
      for (const launch of launched) leads.push(lead(launch.terminalId, launch.workspaceId, launch.path, "web", stateOf(launch.run).leads[0].run, launch.projectId));
    }
    const projects = [
      { id: "project", name: "web", path: "/project/settings", kind: "git", hostId: "fake", teams: [] },
      { id: "other-project", name: "support", path: "/project/other", kind: "git", hostId: "fake", teams: [] },
    ];
    const state = {
      ...base, leads, projects,
      presets: params.get("teams") === "none" ? [] : [{ id: "sidebar-preset", team: { ...sidebarTeam, name: "Workspace preset" }, updatedAt: "2026-12-08T14:00:00Z" }],
      pluginReady: { cli: params.get("setup") !== "problem", problems: params.get("setup") === "problem" ? ["The Conductor CLI could not be installed."] : [] },
      focused: focused && {
        ...focused,
        name: params.get("workspace") === "long" ? "feature-sidebars-with-an-intentionally-long-worktree-name-that-cannot-fit" : focused.name,
        projectName: projects.find((project) => project.id === focused.projectId)?.name,
        agents: main && params.get("agents") !== "none" && !launched.some((launch) => launch.terminalId === "loose-agent")
          ? [{ terminalId: "loose-agent", title: "Explore keyboard shortcuts", agent: "claude", state: "working", role: null }] : [],
      },
    };
    if (params.get("state") === "error" && !sidebarFaults.has("state")) {
      sidebarFaults.add("state");
      throw new Error("The sidebar state did not answer.");
    }
    if (stateHold) await stateHold;
    return state;
  };
  const sidebarTeam = { version: 1, name: "web", goal: "", mode: "team", lead: { agent: "claude", model: "opus" }, roles: [], candidates: [] };
  const sidebarPage = async (input) => {
    sidebarRequests.push({ ...input });
    const kind = input.endedAfter === undefined ? "active" : "ended";
    const badge = kind === "active" && input.limit === 1;
    if (sidebar === "runs-loading" && !badge) return new Promise(() => {});
    const fault = badge ? "active-badge" : kind;
    if (sidebar === "runs-error" && !sidebarFaults.has(fault)) {
      sidebarFaults.add(fault);
      throw new Error(kind === "active" ? "Active runs did not answer." : "Ended runs did not answer.");
    }
    const offset = input.cursor === undefined ? 0 : Number(input.cursor);
    if (!Number.isInteger(offset) || offset < 0 || (!badge && input.limit !== 50)) throw new Error("fake orca: invalid sidebar page request");
    let source = sidebar === "shell-badges" ? sidebarRows.concat(sidebarBadgeRows) : sidebarRows;
    if (sidebar === "runs-ended-many" && kind === "ended") {
      const example = sidebarRows.find((entry) => entry.id === "outcome-done");
      source = Array.from({ length: 56 }, (_, index) => {
        const date = new Date(Date.parse(example.endedAt) - index * 60_000).toISOString();
        return { ...example, id: `sidebar-ended-${index}`, title: `Completed run ${index + 1}`, createdAt: date, updatedAt: date, endedAt: date };
      });
    }
    const boundary = input.endedAfter === undefined ? null : Date.parse(input.endedAfter);
    if (Number.isNaN(boundary)) throw new Error("fake orca: invalid endedAfter");
    const entries = source.filter((entry) =>
      (!input.status || entry.status === input.status) &&
      (!input.projectId || entry.projectId === input.projectId) &&
      (input.scope !== "live" || !entry.archived) &&
      (input.scope !== "archived" || entry.archived) &&
      (boundary === null || (entry.endedAt !== null && Date.parse(entry.endedAt) >= boundary)));
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const next = offset + input.limit;
    // Simulate a row repeated across two different active-list cursors.
    const start = sidebar === "runs-factory" && kind === "active" && !badge && offset === 50 ? offset - 1 : offset;
    return { entries: entries.slice(start, next), total: entries.length, nextCursor: next < entries.length ? String(next) : null };
  };

  const archiveRows = () => rows ??= archiveFixtures();
  const archivePage = async (input) => {
    archiveRequests.push({ ...input });
    const { scope, status, limit, cursor } = input;
    const offset = [undefined, "fixture-middle", "fixture-tail"].indexOf(cursor) * 50;
    if (scope !== "all" || status !== "closed" || limit !== 50 || offset < 0) throw new Error("fake orca: invalid History page request");
    if (archive === "loading") return new Promise(() => {});
    if ((archive === "hold-next" || archive === "hold-error") && offset === 50) {
      // Real keyboard input releases the pending page after the verifier captures Load more disabled.
      await new Promise((resolve) => {
        const release = (event) => {
          if (event.key.toLowerCase() !== "g") return;
          window.removeEventListener("keydown", release);
          resolve();
        };
        window.addEventListener("keydown", release);
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (archive === "hold-error" && offset === 50) throw new Error("the old page failed");
    if (archive === "initial-error" && archiveRequests.length === 1) throw new Error("the worker did not answer.");
    if (archive === "next-error" && offset === 50 && archiveRequests.filter((request) => request.cursor === cursor).length === 1) {
      throw new Error("the next page did not answer.");
    }
    const entries = archiveRows().filter((entry) => !input.projectId || entry.projectId === input.projectId);
    return { entries: entries.slice(offset, offset + limit), total: entries.length, nextCursor: offset + limit < entries.length ? offset === 0 ? "fixture-middle" : "fixture-tail" : null };
  };

  const archiveDetail = (id) => {
    const row = archiveRows().find((entry) => entry.id === id);
    if (!row) return null;
    const { tasks, members, ...fields } = row;
    return { ...fixtures["outcome-archived"], ...fields, tasks: [], members: [], posts: [], events: [], claims: [], batches: [], derivedOutcome: row.outcome };
  };
  window.orca = Object.freeze({
    api: { major: 1, minor: 0 },
    locale: "en-US",
    host: { call: async () => ({}), has: () => false },
    plugin: {
      request: async (name, input) => {
        const method = name.startsWith("api.") ? name.slice(4) : "";
        if (method === "approvals" || method === "factorySummary" || method === "openApprovalLink" || method === "openWorktree"
          || method === "pendingGrants" || method === "denyGrantRequest" || Object.hasOwn(queueAction, method)) {
          approvalRequests.push({ name, input });
          if (method === "approvals") return readApprovals(input);
          if (method === "factorySummary") {
            const view = approvalsFor({ ...input, limit: 1 }, approvalDataset);
            return { ...approvalsFixtures.worker.summary, scope: view.scope, waitingOnYou: view.counts.waitingOnYou, escalations: view.counts.escalated };
          }
          if (method === "pendingGrants") {
            const snapshot = [...pendingRequests.values()].map(({ request }) => request)
              .filter(({ expiresAt }) => Date.parse(expiresAt) > Date.now());
            if (grantReadHold) await grantReadHold.wait;
            if ((approvalFaults.get("grant-read") ?? fail) === "grant-read-error") throw new Error("The terminal requests did not answer.");
            return snapshot;
          }
          if (method === "denyGrantRequest") {
            const fault = approvalFaults.get("deny") ?? fail;
            const pending = pendingRequests.get(input.requestId);
            if (!pending || Date.parse(pending.request.expiresAt) <= Date.now() || fault === "deny-refused") {
              return refusal("GRANT_REQUEST_EXPIRED", "This request expired.");
            }
            closeGrant(input.requestId);
            if (fault === "deny-lost") throw new Error("The Deny response was lost.");
            return { ok: true };
          }
          if (method === "openWorktree") {
            if (!takeover || input.workspaceId !== takeover.workspaceId || input.path !== takeover.worktreePath) {
              return { ok: false, error: "That checkout is not a workspace in Orca." };
            }
            return open === "editor-refused" ? { ok: false, error: "Orca could not open the checkout." } : { ok: true };
          }
          if (method === "openApprovalLink") {
            const result = exactCard(input);
            if (!result.ok) return result;
            const { card } = result;
            if (!card.links.some(({ kind }) => kind === input.kind)) return queueRefusal("unsupported", "This link is not available on the card.");
            if (open === "refused") return queueRefusal("host-failed", "Orca refused to open the approval link.");
            if (input.kind === "run" && card.run) return { ok: true, target: { kind: "run", runId: card.run.id } };
            if (input.kind === "item" && card.item) return { ok: true, target: { kind: "item", itemId: card.item.id } };
            return { ok: true };
          }
          return commitApproval(method, input);
        }
        if (name === "api.panelScope") {
          if (typeof input.allProjects === "boolean") localStorage.setItem("fake.panelScope", String(input.allProjects));
          return localStorage.getItem("fake.panelScope") === "true";
        }
        if (name === "api.runs") return sidebar && (input.status === "active" || input.endedAfter !== undefined) ? sidebarPage(input) : archivePage(input);
        if (sidebar) {
          if (name === "api.state") return sidebarState();
          if (name === "api.teamFiles") {
            if (params.get("teams") === "none") return [];
            return [{ file: ".conductor/teams/web.team.json", title: "web", team: sidebarTeam, errors: [] }];
          }
          if (["api.start", "api.adopt", "api.setMode", "api.confirmBrief", "api.endSession", "api.openReport", "api.focus"].includes(name)) {
            sidebarActions.push({ name, input });
          }
          if (name === "api.start" || name === "api.adopt") {
            if (params.get("launch") === "error") throw new Error("Could not launch the team.");
            if (params.get("launch") === "pending") return new Promise(() => {});
            const workspaceId = name === "api.adopt" ? input.workspaceId : input.newWorkspace?.name ?? focus;
            const terminalId = input.terminalId ?? `sidebar-launched-${launched.length + 1}`;
            const path = input.workspacePath ?? input.path ?? `/project/${workspaceId}`;
            if (params.get("launch") === "held") await new Promise((resolve) => { releaseLaunch = resolve; });
            const now = new Date().toISOString();
            const run = { ...fixtures["outcome-active"], id: `run-${terminalId}`, title: input.request || "Adopted agent", leadAgentId: terminalId, createdAt: now, updatedAt: now };
            const projectId = focus === "other" ? "other-project" : "project";
            launched.push({ terminalId, workspaceId, path, projectId, run });
            sidebarRows.push({
              ...primaryRow, id: run.id, title: run.title, leadAgentId: terminalId, createdAt: now, updatedAt: now, projectId, projectPath: path,
              projectName: projectId === "project" ? "web" : "support",
            });
            changed();
            window.__sidebarLaunchCompleted = true;
            return name === "api.adopt" ? { ok: true } : { terminalId, workspaceId, path };
          }
          if (name === "api.confirmBrief") { confirmed = true; changed(); return { ok: true, notified: true }; }
          if (name === "api.setMode") { modes.set(input.terminalId, input.mode); changed(); return { ok: true }; }
          if (name === "api.endSession") { endedLeads.add(input.terminalId); changed(); return { ok: true }; }
          if (name === "api.openReport" && !input.runId.startsWith("RARC")) {
            if (params.has("approvals")) approvalRequests.push({ name, input });
            return open === "report-refused" ? { ok: false, error: "Orca refused to open the run report." } : { ok: true };
          }
        }
        if (name === "api.state" && (session || approval)) return sessionState();
        if (approval) {
          const { plan } = approvalFixtures.pendingBrief;
          if (name === "api.approvalFor") {
            if (!grant || input.planPath !== grant.scope.planPath || input.phase !== grant.scope.phase || input.projectId !== grant.scope.repo) return null;
            return grant?.state === "granted" && Date.parse(grant.expiresAt) <= Date.now() ? { ...grant, state: "expired" } : grant;
          }
          if (name === "api.grantApproval") {
            if ((input.projectId !== undefined && input.projectId !== "project") || (input.planPath !== undefined && input.planPath !== plan.path)
              || (input.phase !== undefined && input.phase !== phase)) {
              return refusal("APPROVAL_SCOPE_MISMATCH", "The approval is for a different target. Review the current target and approve again.");
            }
            if (input.terminalId !== "lead-1" || input.expectedDigest !== plan.digest || approval === "error") {
              return refusal("GRANT_DIGEST_STALE", "The plan changed. Review the current plan and approve again.");
            }
            grant = { ...approvalFixtures.grant, scope: { repo: "project", planPath: plan.path, phase }, grantedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
            changed();
            return { ok: true, record: grant };
          }
          if (name === "api.undoApproval" || name === "api.revokeApproval") {
            if (grant?.id !== input.approvalId || grant.state !== "granted") return refusal("APPROVAL_NOT_FOUND", "This approval cannot be withdrawn.");
            grant = { ...grant, state: "revoked", status: "revoked" };
            changed();
            return { ok: true, record: grant };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (name === "api.state" && stateOf) {
          const state = stateOf(fixtures[runId]);
          return { ...state, leads: state.leads.map((lead) => ({ projectId: state.focused?.projectId ?? null, ...lead })) };
        }
        if (name === "api.runDetail") {
          if (input.runId.startsWith("RARC")) return archiveDetail(input.runId);
          return fixtures[input.runId] ? JSON.parse(JSON.stringify(fixtures[input.runId])) : null;
        }
        if (name === "api.openReport") {
          if (archive === "workspace-missing" && input.runId === "RARC003") return { ok: false, error: "This run's workspace no longer exists." };
          if (!fixtures[input.runId] && !archiveRows().some((entry) => entry.id === input.runId)) return { ok: false, error: "Run not found." };
          const report = new URL("run-harness.html", location.href);
          report.searchParams.set("run", input.runId);
          report.searchParams.set("theme", theme);
          location.assign(report.href);
          return { ok: true };
        }
        if (name === "api.focus") { window.__focused.push(input.terminalId); return { ok: true }; }
        throw new Error(`fake orca: no handler for ${name}`);
      },
      on: (event, listener) => {
        if (event === "changed") changeListeners.add(listener);
        return { dispose() { changeListeners.delete(listener); } };
      },
    },
    on: (event, callback) => {
      if (event === "workspace.changed") focusChanged = callback;
      return { dispose() {} };
    },
    document: {
      get: async () => ({ version: 1, readOnly: false, content: { kind: "text", text: params.get("doc") ?? JSON.stringify({ agentTeamRun: runId, note: "Opens the Conductor run report." }) } }),
      onDidChange: () => ({ dispose() {} }),
      applyEdit: async () => { throw new Error("the run report must not edit its document"); },
    },
  });
})();
