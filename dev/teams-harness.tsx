// The panel's Teams tab at sidebar width, against a fake worker: one team file and two presets. Rename the file's team
// with window.__renameFile("New name") to see the list follow without a reload; presets rename through the real UI.
// Panel scenarios use the production mount and fake-orca.js; only explicit driver modes replace the mount.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AppState, ApprovalCard, RunDetail } from "../src/shared/views";
import type { Team } from "../src/shared/team";
import { overviewOf } from "../src/ui/run/common";
import { PresetEditor } from "../src/ui/panel/preset-editor";
import { TeamsTab } from "../src/ui/panel/teams";
import { StagedSidebar } from "../src/ui/panel/staged-shell";
import { ApprovalCard as ApprovalCardView, ApprovalCardCompact, type ApprovalPolicy } from "../src/ui/panel/approval-card";
import { ApprovalActions, ApprovalResultNotice, type ActionOutcome } from "../src/ui/panel/approval-actions";
import { ApprovalsTab } from "../src/ui/panel/approvals";
import { readApprovals } from "../src/ui/panel/approvals-data";
import { GrantRequestContext, GrantRequestList, useGrantRequests } from "../src/ui/panel/grant-card";
import type { PanelScope } from "../src/ui/panel/tabs";
import { RefreshEpoch, ScopeLease } from "../src/ui/panel/use-polled";
import { call } from "../src/ui/orca";

const team = (name: string): Team => ({ version: 1, name, goal: "", mode: "auto", lead: { agent: "claude", model: undefined, effort: undefined }, roles: [], candidates: [{ name: "claude", agent: "claude", model: "sonnet", effort: undefined, notes: "" }] });
const store = {
  files: [{ file: ".conductor/teams/common.team.json", title: "common", team: team(""), errors: [] as string[] }],
  presets: [{ id: "p-1", team: team("common"), updatedAt: "" }, { id: "p-2", team: team("GPT领导"), updatedAt: "" }],
};
const listeners = new Set<() => void>();
(window as unknown as { __renameFile(name: string): void }).__renameFile = (name: string) => {
  store.files = store.files.map((entry) => ({ ...entry, title: name, team: team(name) }));
};

const harness = window as Window & {
  __setPanelRun?: (stateOf: (run: RunDetail) => AppState) => void;
  __panelDriverMounted?: boolean;
  __mountSidebar?: () => void;
  __hintApproval?: (card: string) => number;
  __consumedApprovalHints?: number[];
  __setApprovalHintProject?: (focused: boolean) => void;
  __refreshApprovalHints?: () => void;
};
const stateOf = (run: RunDetail): AppState => {
  const path = "/project/settings";
  return {
    focused: { workspaceId: "workspace", name: "settings", branch: "main", path, projectId: "project", projectPath: path, projectName: "Settings", projectKind: "git", agents: [] },
    leads: [{
      terminalId: run.leadAgentId, workspaceId: "workspace", workspaceName: "settings", projectId: "project", path,
      teamTitle: "Settings team", source: "inline", team: { ...team("Settings team"), mode: "team" },
      configured: "team", override: null, locked: "team", effective: "team", state: run.status === "active" ? "working" : "done",
      ended: false, createdAt: run.createdAt, roles: [],
      members: run.members.map((member) => ({
        terminalId: member.agentId, role: member.role, title: member.title, agent: member.agent ?? "claude",
        model: member.model ?? undefined, state: member.state,
      })),
      pendingBrief: null, run: overviewOf(run), runCount: 1,
    }],
    planners: [], projects: [], presets: [], settings: { directive: false, defaultTeam: "" },
    pluginReady: { cli: true, problems: [] },
  };
};

const teamsHost = {
  api: { major: 1, minor: 9 },
  locale: "en-US",
  host: { call: async () => ({}), has: () => false },
  on: () => ({ dispose() {} }),
  plugin: {
    on: () => ({ dispose() {} }),
    request: async (name: string, input: { id?: string; name?: string; team?: Team }) => {
      if (name === "api.teamFiles") return JSON.parse(JSON.stringify(store.files));
      if (name === "api.catalog") return { agents: ["claude", "codex"], models: { claude: ["sonnet", "opus"] }, efforts: ["low", "medium", "high"] };
      if (name === "api.updatePreset") {
        if (!input.team || !input.id) return { ok: false, errors: ["preset: missing"] };
        store.presets = store.presets.map((preset) => (preset.id === input.id ? { ...preset, team: input.team!, updatedAt: "now" } : preset));
        listeners.forEach((listener) => listener());
        return { ok: true, preset: store.presets.find((preset) => preset.id === input.id) };
      }
      if (name === "api.renamePreset") {
        const title = (input.name ?? "").trim();
        if (!title) return { ok: false, error: "empty" };
        if (store.presets.some((preset) => preset.id !== input.id && preset.team.name.toLowerCase() === title.toLowerCase())) return { ok: false, error: "taken" };
        store.presets = store.presets.map((preset) => (preset.id === input.id ? { ...preset, team: { ...preset.team, name: title } } : preset));
        listeners.forEach((listener) => listener());
        return { ok: true };
      }
      return { ok: true };
    },
  },
};

function App() {
  const [presets, setPresets] = useState(store.presets);
  const [editing, setEditing] = useState<(typeof store.presets)[number] | null>(null);
  listeners.clear();
  listeners.add(() => setPresets([...store.presets]));
  const state = { focused: { path: "/proj", name: "main", projectName: "TERALEMO-CODE" }, presets, planners: [] } as unknown as AppState;
  if (editing) {
    return (
      <PresetEditor
        preset={editing}
        onClose={() => {
          setEditing(null);
          setPresets([...store.presets]);
        }}
      />
    );
  }
  return (
    <div style={{ width: 380, padding: 12 }}>
      <TeamsTab state={state} refresh={() => setPresets([...store.presets])} onEditPreset={setEditing} />
    </div>
  );
}

function SessionDriver({ mountSidebar }: { mountSidebar(): void }) {
  const grants = useGrantRequests();
  return <section aria-label="Session" className="stack pad">
    <GrantRequestContext.Provider value={grants}><GrantRequestList /></GrantRequestContext.Provider>
    <button type="button" className="btn" onClick={mountSidebar}>Mount Sidebar</button>
  </section>;
}

const consumedHints: number[] = [];
function ApprovalHintDriver() {
  const [focus, setFocus] = useState(() => ({ lease: new AbortController(), focused: true }));
  const [state, setState] = useState<AppState>();
  const [card, setCard] = useState<ApprovalCard>();
  const [hint, setHint] = useState<{ card: string; id: number }>();
  const [epoch, setEpoch] = useState(0);
  const nextId = useRef(0);
  const [result, setResult] = useState<ActionOutcome>();
  const policyCase = new URLSearchParams(location.search).get("approvalPolicy") === "1";
  const scope: PanelScope = { ready: true, allProjects: false, projectId: focus.focused ? "project" : null, workspacePath: focus.focused ? "/project/settings" : null };
  const refresh = () => setEpoch((epoch) => epoch + 1);

  const send = (card: string) => {
    const id = ++nextId.current;
    setHint({ card, id });
    return id;
  };
  useEffect(() => {
    harness.__hintApproval = send;
    harness.__consumedApprovalHints = consumedHints;
    harness.__setApprovalHintProject = (focused) => setFocus((current) => current.focused === focused ? current : { lease: new AbortController(), focused });
    harness.__refreshApprovalHints = refresh;
    void call("state").then(setState);
    void readApprovals({ projectId: "project" }, { filter: "all", limit: 1 }).then((view) => setCard(view.cards[0]), () => {});
  }, []);
  useEffect(() => () => focus.lease.abort(), [focus.lease]);

  return <div className="stack pad">
    {card && !policyCase && <ApprovalCardCompact card={card} now={Date.now()} onOpen={() => send(card.id)} />}
    {state && <ScopeLease.Provider value={focus.lease.signal}><RefreshEpoch.Provider value={epoch}>
      {policyCase && card ? <PolicyExample card={card} scope={scope} onResult={setResult} /> :
      <ApprovalsTab scope={scope} state={state} refresh={refresh}
        goTo={(_target, hint) => { if (typeof hint === "object") send(hint.card); }}
        hint={hint ? { card: hint.card } : null} hintId={hint?.id ?? null}
        consumeHint={(id) => {
          consumedHints.push(id);
          setHint((current) => current?.id === id ? undefined : current);
        }} />}
      {result && <ApprovalResultNotice result={result} />}
    </RefreshEpoch.Provider></ScopeLease.Provider>}
  </div>;
}

function PolicyExample({ card, scope, onResult }: { card: ApprovalCard; scope: PanelScope; onResult(result: ActionOutcome): void }) {
  const [handedOff, setHandedOff] = useState(false);
  const policy: ApprovalPolicy = ({ name }) => name === "retry"
    ? { kind: "handoff", goTo: () => setHandedOff(true) }
    : { kind: "disabled", reason: "Unavailable in this example" };
  return <>
    <ApprovalCardView card={card} now={Date.now()} policy={policy}
      renderActions={(policy) => <ApprovalActions card={card} scope={scope} policy={policy} onResult={onResult} />} />
    {handedOff && <p role="status">Handed off to Approvals</p>}
  </>;
}

if (harness.__setPanelRun) {
  harness.__setPanelRun(stateOf);
  const params = new URLSearchParams(location.search);
  if (params.get("grantCutover") === "1") {
    harness.__panelDriverMounted = true;
    const element = document.getElementById("root")!;
    const session = createRoot(element);
    const mountSidebar = () => {
      delete harness.__mountSidebar;
      session.unmount();
      createRoot(element).render(<StagedSidebar />);
    };
    harness.__mountSidebar = mountSidebar;
    session.render(<SessionDriver mountSidebar={mountSidebar} />);
  } else if (params.get("approvalHintDriver") === "1") {
    harness.__panelDriverMounted = true;
    createRoot(document.getElementById("root")!).render(<ApprovalHintDriver />);
  }
} else {
  Object.assign(window, { orca: teamsHost });
  createRoot(document.getElementById("root")!).render(<App />);
}
