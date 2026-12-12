import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { AppState } from "../../shared/views";
import type { Preset } from "../../shared/team";
import { t } from "../i18n";
import { Banner, Button, Empty, Icon, Spinner, TabBar } from "../kit";
import { call, onChanged, orca } from "../orca";
import { ArchiveTab } from "./archive";
import { GrantBadge } from "./grant-badge";
import { GrantRequestContext, GrantRequestList, useGrantRequests } from "./grant-card";
import { HeaderBanner } from "./header-banner";
import { useFactoryHeader } from "./header-state";
import { OpenFactory } from "./open-factory";
import { PresetEditor } from "./preset-editor";
import { DEFAULT_TAB, selectorOf, TAB_IDS, TABS, type GoToHint, type MoreId, type PanelScope, type TabBadge, type TabId } from "./tabs";
import { reloadTeamFiles } from "./team-files";
import { TeamsTab } from "./teams";
import { RefreshEpoch, ScopeLease } from "./use-polled";

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const focusId = (state: AppState) => state.focused?.workspaceId ?? state.focused?.path ?? null;

function useSidebarState() {
  const [snapshot, setSnapshot] = useState<{ state: AppState; allProjects: boolean; generation: number } | null>(null);
  const [generation, setGeneration] = useState(0);
  const [changingScope, setChangingScope] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(0);
  const lease = useRef<AbortController | null>(null);
  const resolved = useRef<number | null>(null);
  const stateRef = useRef<AppState | null>(null);
  const scopeWrite = useRef<Promise<boolean> | null>(null);
  const refreshPending = useRef(false);
  const refreshAgain = useRef(false);

  const resolveScope = useCallback((allProjects?: boolean) => {
    const request = ++current.current;
    lease.current?.abort();
    lease.current = new AbortController();
    resolved.current = null;
    setGeneration(request);
    setError(null);
    if (allProjects !== undefined) {
      setChangingScope(true);
      scopeWrite.current = call("panelScope", { allProjects });
    }
    const write = scopeWrite.current;
    void Promise.all([call("state"), write ?? call("panelScope", {})])
      .then(([state, scoped]) => {
        if (request !== current.current) return;
        resolved.current = request;
        stateRef.current = state;
        setSnapshot({ state, allProjects: scoped, generation: request });
        setChangingScope(false);
      }, (reason: unknown) => {
        if (request === current.current) setError(message(reason));
      })
      .finally(() => { if (scopeWrite.current === write) scopeWrite.current = null; });
  }, []);

  const refresh = useCallback(() => {
    if (current.current !== resolved.current) return;
    if (refreshPending.current) { refreshAgain.current = true; return; }
    const request = current.current;
    refreshPending.current = true;
    void call("state")
      .then((state) => {
        if (request !== current.current) return;
        const previous = stateRef.current;
        if (previous && (focusId(previous) !== focusId(state) || previous.focused?.projectId !== state.focused?.projectId)) {
          resolveScope();
          return;
        }
        stateRef.current = state;
        setError(null);
        setSnapshot((old) => old?.generation === request ? { ...old, state } : old);
      }, (reason: unknown) => { if (request === current.current) setError(message(reason)); })
      .finally(() => {
        refreshPending.current = false;
        if (refreshAgain.current) { refreshAgain.current = false; refresh(); }
      });
  }, [resolveScope]);

  useEffect(() => {
    resolveScope();
    const off = onChanged(refresh);
    const timer = setInterval(refresh, 5000);
    const focus = orca().on("workspace.changed", () => resolveScope());
    return () => { ++current.current; lease.current?.abort(); off(); clearInterval(timer); focus.dispose(); };
  }, [refresh, resolveScope]);

  const ready = snapshot?.generation === generation;
  const focused = ready ? snapshot.state.focused : null;
  const scope: PanelScope = { ready, allProjects: snapshot?.allProjects ?? false, projectId: focused?.projectId ?? null, workspacePath: focused?.path ?? null };
  const globalHistory = snapshot?.allProjects === true && !changingScope;
  return { state: snapshot?.state ?? null, focused, scope, globalHistory, error, refresh, resolveScope, lease: lease.current?.signal ?? null };
}

const PANEL_ID = "sidebar-panel";

export function StagedSidebar() {
  const { state, focused, scope, globalHistory, error, refresh: refreshState, resolveScope, lease } = useSidebarState();
  const grants = useGrantRequests();
  const [epoch, setEpoch] = useState(0);
  const [tab, setTab] = useState<TabId>(DEFAULT_TAB);
  const [more, setMore] = useState<MoreId | null>(null);
  const [menu, setMenu] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menu) menuRef.current?.querySelector("button")?.focus();
  }, [menu]);
  const [preset, setPreset] = useState<Preset | null>(null);
  const hintSequence = useRef(0);
  const [hint, setHint] = useState<{ target: TabId; value: GoToHint; id: number } | null>(null);
  const goTo = useCallback((target: TabId | MoreId, value?: GoToHint) => {
    setMenu(false);
    if (target === "teams" || target === "history") { setMore(target); setHint(null); return; }
    setMore(null);
    setTab(target);
    setHint(value === undefined ? null : { target, value, id: ++hintSequence.current });
  }, []);
  const consumeHint = useCallback((id: number) => setHint((old) => old?.id === id ? null : old), []);
  const header = useFactoryHeader(scope.projectId);
  const refresh = () => {
    grants.refresh();
    if (scope.ready) {
      refreshState();
      reloadTeamFiles();
      header.refresh();
    } else resolveScope();
    setEpoch((value) => value + 1);
  };
  const editingPreset = preset !== null && more === "teams";
  const project = focused && [...new Set([focused.projectName, focused.name, focused.branch].filter(Boolean))].join(" · ");
  const Content = TABS[tab].component;
  const delivered = !more && hint?.target === tab ? hint : null;
  const Runs = TABS.runs.component;
  const showingRuns = !more && tab === "runs";
  const pending = !scope.ready && !error;
  const selector = selectorOf(scope);

  return (
    <ScopeLease.Provider value={lease}><RefreshEpoch.Provider value={epoch}>
      <SidebarBadges scope={scope}>{(options) => (
        <div className="stack staged-sidebar">
          <header className="stick stack sidebar-header">
            <div className="row between">
              <div className="row grow">
                <span className="tile" style={{ "--tone": "var(--primary)" } as CSSProperties}><Icon name="users" /></span>
                <h1 className="h2">{t("sidebar.title")}</h1>
              </div>
              <GrantBadge visible={grants.requests.length > 0} goTo={goTo} />
              {scope.ready ? header.action : null}
              <Button icon="refresh" title={t("sidebar.refresh")} variant="ghost" size="sm" onClick={refresh} />
              <OpenFactory />
            </div>
            <div className="row between">
              {project ? <span className="tiny muted ellipsis sidebar-project" title={project}>{project}{header.projectState}</span> : <span className="grow" />}
              <label className="row tiny muted sidebar-scope">
                <input type="checkbox" checked={scope.allProjects} disabled={!scope.ready} onChange={(event) => resolveScope(event.target.checked)} />
                {t("app.allProjects")}
              </label>
            </div>
            {scope.ready ? <HeaderBanner>{header.banner}</HeaderBanner> : null}
            <div className="sidebar-nav">
              <TabBar value={more ? null : tab} options={options} label={t("sidebar.tabs.label")} panelId={PANEL_ID} onChange={goTo} />
              <div className="sidebar-more" onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false);
              }} onKeyDown={(event) => {
                if (event.key === "Escape" && menu) { event.stopPropagation(); setMenu(false); moreButton.current?.focus(); }
                const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("button");
                if (!items?.length || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const index = Array.from(items).findIndex((item) => item === document.activeElement);
                const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                  : (index + (event.key === "ArrowDown" ? 1 : items.length - 1) + items.length) % items.length;
                items[next]?.focus();
              }}>
                <button ref={moreButton} type="button" className="btn ghost sm icon" aria-label={t("sidebar.more")} title={t("sidebar.more")}
                  aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
                  <Icon name="more" />
                </button>
                {menu ? <div ref={menuRef} role="menu" className="card stack sidebar-menu" aria-label={t("sidebar.more")}>
                  {(["teams", "history"] as const).map((id) => <button key={id} type="button" role="menuitem" className="btn ghost sm" onClick={() => goTo(id)}>{t(`sidebar.tabs.${id}`)}</button>)}
                </div> : null}
              </div>
            </div>
            {scope.ready && state?.pluginReady.problems.length ? (
              <Banner tone="error"><strong>{t("app.problems")}</strong>{state.pluginReady.problems.map((problem) => <div key={problem}>{problem}</div>)}</Banner>
            ) : null}
          </header>
          {preset && <div hidden={!editingPreset}>
            <PresetEditor preset={preset} onClose={() => { setPreset(null); refresh(); }} />
          </div>}
          {!editingPreset && <main className="stack sidebar-body">
            {error ? <Banner tone="error" action={<Button size="sm" onClick={refresh}>{t("app.retry")}</Button>}>{t("app.error", { error })}</Banner> : null}
            {pending ? <div className="empty row" role="status"><Spinner />{t("app.loading")}</div> : null}
            {more ? <section className="stack" aria-labelledby="sidebar-more-title">
              <div className="row"><Button icon="left" size="sm" variant="ghost" onClick={() => { goTo(tab); moreButton.current?.focus(); }}>{t("sidebar.back")}</Button><h2 className="h2" id="sidebar-more-title">{t(`sidebar.tabs.${more}`)}</h2></div>
              {more === "teams" ? state && scope.ready && <TeamsTab state={state} refresh={refresh} onEditPreset={setPreset} />
                : globalHistory ? <ArchiveTab key={`all:${epoch}`} projectId={null} allProjects />
                  : scope.ready && (selector && "projectId" in selector
                    ? <ArchiveTab key={`project:${selector.projectId}:${epoch}`} projectId={selector.projectId} allProjects={false} />
                    : <Empty icon="folder">{t("app.noFocusedProject")}</Empty>)}
            </section> : null}
            {state ? <div id={showingRuns ? PANEL_ID : undefined} role="tabpanel" aria-labelledby={`${PANEL_ID}-runs`} hidden={!showingRuns}>
              <Runs scope={scope} state={state} refresh={refresh} goTo={goTo} visible={showingRuns} hint={showingRuns ? delivered?.value ?? null : null}
                hintId={showingRuns ? delivered?.id ?? null : null} consumeHint={consumeHint} />
            </div> : null}
            {!more && tab !== "runs" && (state || tab === "approvals") ? <div id={PANEL_ID} role="tabpanel" aria-labelledby={`${PANEL_ID}-${tab}`}
              className={tab === "approvals" ? "stack" : undefined}>
              {tab === "approvals" && <GrantRequestContext.Provider value={grants}><GrantRequestList /></GrantRequestContext.Provider>}
              {state && <Content scope={scope} state={state} refresh={refresh} goTo={goTo} hint={delivered?.value ?? null} hintId={delivered?.id ?? null} consumeHint={consumeHint} />}
            </div> : null}
          </main>}
        </div>
      )}</SidebarBadges>
    </RefreshEpoch.Provider></ScopeLease.Provider>
  );
}

function SidebarBadges({ scope, children }: { scope: PanelScope; children(options: { value: TabId; label: string; badge: TabBadge | null }[]): React.ReactNode }) {
  const badges = {
    overview: TABS.overview.useBadge(scope),
    inbox: TABS.inbox.useBadge(scope),
    approvals: TABS.approvals.useBadge(scope),
    runs: TABS.runs.useBadge(scope),
  };
  return children(TAB_IDS.map((value) => ({ value, label: t(`sidebar.tabs.${value}`), badge: badges[value] })));
}
