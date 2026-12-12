import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApprovalCard as Card, ApprovalFilter, ApprovalLast, ApprovalLink, ComingUpEntry } from "../../shared/views";
import { t } from "../i18n";
import { Banner, Button, Chip, Empty, FilterPills, Spinner, useNow } from "../kit";
import { call, callOwner } from "../orca";
import { agoText } from "../run/common";
import { ApprovalActions, ApprovalResultNotice, TakeOverNotice, type ActionOutcome } from "./approval-actions";
import { ApprovalCard, type ApprovalPolicy } from "./approval-card";
import { readApprovals, useApprovals } from "./approvals-data";
import { selectorOf, type TabProps } from "./tabs";
import { ScopeLease } from "./use-polled";

export { useApprovalsBadge } from "./approvals-data";

const filters = ["all", "plans", "ui", "escalations"] as const;
const direct: ApprovalPolicy = () => ({ kind: "dispatch" });

export function UndoBanner({ last, onUndo, busy }: { last: ApprovalLast; onUndo(): void; busy: boolean }) {
  return <Banner tone="info" action={last.undoable && <Button onClick={onUndo} disabled={busy} size="sm">{t("approvals.undo.action")}</Button>}>
    <div>{last.message}</div>
    {last.undoable && last.undoUntil === "next-block-start" && <div className="tiny muted">{t("approvals.undo.hint")}</div>}
  </Banner>;
}

export function ComingUpList({ entries, total, open, onToggle }: { entries: ComingUpEntry[]; total: number; open: boolean; onToggle(): void }) {
  if (!total) return null;
  const shown = entries.slice(0, 5);
  return <section className="stack">
    <div><Chip on={open} pressed={open} onClick={onToggle}>{t("approvals.comingUp.title")}</Chip></div>
    {open && <>
      <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {shown.map(({ item, gate, gateKind, after, uncertain, run }) => {
          const kind = t(`approvals.kinds.${gateKind}`);
          return <li className="card stack" key={`${item.id}:${gate}`} style={{ overflowWrap: "anywhere" }}>
            <strong>{item.label} · {item.title}</strong>
            <span className="small muted">{kind}{gate !== kind && ` · ${gate}`}</span>
            <span className="small muted">{after !== null
              ? t(uncertain ? "approvals.comingUp.mayReachAfter" : "approvals.comingUp.after", { stage: after })
              : t(uncertain ? "approvals.comingUp.mayReach" : "approvals.comingUp.reaches")}</span>
            {run && <span className="tiny muted">{t("approvals.comingUp.progress", { team: run.team ?? run.id, ...run.progress })}</span>}
          </li>;
        })}
      </ul>
      {total > shown.length && <span className="tiny muted">{t("approvals.comingUp.more", { extra: total - shown.length })}</span>}
    </>}
  </section>;
}

export function ApprovalsTab(props: TabProps) {
  const { scope } = props;
  return !scope.ready ? null : selectorOf(scope)
    ? <ApprovalQueue key={scope.allProjects ? "all" : `project:${scope.projectId}`} {...props} />
    : <UnscopedApprovals hint={props.hint} hintId={props.hintId} consumeHint={props.consumeHint} />;
}

function UnscopedApprovals({ hint, hintId, consumeHint }: Pick<TabProps, "hint" | "hintId" | "consumeHint">) {
  const [unresolved, setUnresolved] = useState(false);
  const card = typeof hint === "object" ? hint?.card : undefined;
  useLayoutEffect(() => {
    if (!card || hintId === null) return;
    setUnresolved(true);
    consumeHint(hintId);
  }, [card, hintId, consumeHint]);
  return <div className="stack">
    <Empty icon="folder">{t("app.noFocusedProject")}</Empty>
    {unresolved && <Banner tone="warn">{t("approvals.hintUnresolved")}</Banner>}
  </div>;
}

function ApprovalQueue({ scope, refresh, hint, hintId, consumeHint }: TabProps) {
  const lease = useContext(ScopeLease);
  const [pickedFilter, setFilter] = useState<ApprovalFilter>("all");
  const hintCard = typeof hint === "object" ? hint?.card : undefined;
  const filter = hintCard ? "all" : pickedFilter;
  const { value: view, error, retry } = useApprovals(scope, filter);
  const [comingUp, setComingUp] = useState(false);
  const [outcome, setOutcome] = useState<{ lease: AbortSignal; result: ActionOutcome }>();
  const [undoing, setUndoing] = useState(false);
  const [opening, setOpening] = useState<string>();
  const [openError, setOpenError] = useState<{ lease: AbortSignal; text: string }>();
  const [resolution, setResolution] = useState<{ lease: AbortSignal; id: number; card: Card | null }>();
  const target = useRef<HTMLElement>(null);
  const active = useRef(hintId);
  const attempted = useRef<{ lease: AbortSignal; id: number }>(null);
  useLayoutEffect(() => {
    active.current = hintId;
    return () => { active.current = null; };
  }, [hintId]);

  useEffect(() => {
    if (!hintCard || hintId === null || !lease || lease.aborted) return;
    if (attempted.current?.lease === lease && attempted.current.id === hintId) return;
    const selector = selectorOf(scope);
    if (!selector || (!view && !error)) return;
    attempted.current = { lease, id: hintId };
    setFilter("all");
    const finish = (card: Card | null) => {
      if (!lease.aborted && active.current === hintId) setResolution({ lease, id: hintId, card });
    };
    const visible = view?.cards.find(({ id }) => id === hintCard);
    if (visible) finish(visible);
    else void readApprovals(selector, { filter: "all", cardId: hintCard }).then((result) => {
      finish(result.cards.find(({ id }) => id === hintCard) ?? null);
    }, () => finish(null));
  }, [hintCard, hintId, lease, scope, view, error]);

  const handled = resolution && resolution.lease === lease && (hintId === null || resolution.id === hintId) ? resolution : null;
  useLayoutEffect(() => {
    if (hintId === null || handled?.id !== hintId || lease?.aborted || active.current !== hintId) return;
    if (handled.card) {
      target.current?.focus({ preventScroll: true });
      target.current?.scrollIntoView({ block: "nearest" });
    }
    consumeHint(hintId);
  }, [hintId, handled, lease, consumeHint]);

  const select = (next: ApprovalFilter) => {
    if (hintId !== null) { active.current = null; consumeHint(hintId); }
    setResolution(undefined);
    setFilter(next);
  };
  const acceptResult = (result: ActionOutcome) => {
    if (!lease || lease.aborted) return;
    setResolution(undefined);
    setOutcome({ lease, result });
    refresh();
  };
  const undo = async (last: ApprovalLast) => {
    const selector = selectorOf(scope);
    if (!selector || !lease || lease.aborted || undoing || !last.undoable) return;
    setUndoing(true);
    try {
      const result = await callOwner("undoLast", { ...selector, actionId: last.actionId });
      acceptResult(result.ok ? { ...result, message: t("approvals.undo.success") } : result);
    } catch {
      acceptResult({ ok: false, error: "unknown", message: t("approvals.unknownOutcome") });
    } finally {
      setUndoing(false);
    }
  };
  const open = async (card: Card, link: ApprovalLink) => {
    const selector = selectorOf(scope);
    if (!selector || !lease || lease.aborted || opening || link.kind === "item") return;
    setOpening(card.id);
    setOpenError(undefined);
    let key = "approvals.openFailed";
    try {
      const result = await call("openApprovalLink", { ...selector, cardId: card.id, revision: card.revision, kind: link.kind });
      if (lease.aborted) return;
      if (!result.ok) throw new Error(result.message);
      if (result.target?.kind === "run") {
        key = "approvals.reportFailed";
        const report = await call("openReport", { runId: result.target.runId });
        if (!report.ok) throw new Error(report.error);
      }
    } catch (reason) {
      if (!lease.aborted) setOpenError({ lease, text: t(key, { error: reason instanceof Error ? reason.message : String(reason) }) });
    } finally {
      setOpening(undefined);
    }
  };

  const now = useNow();
  const incomplete = !!view?.problems.length;
  const total = view?.counts.byFilter[filter] ?? 0;
  const shown = view?.cards.length ?? 0;
  const pinned = handled?.card && !view?.cards.some(({ id }) => id === handled.card?.id) ? handled.card : null;
  const cards = pinned ? [pinned, ...(view?.cards ?? [])] : view?.cards ?? [];
  const waiting = view?.counts.waitingOnYou ?? 0;
  const oldest = view?.counts.oldestSince;
  const header = incomplete || error ? t("approvals.countUnavailable") : !view ? t("approvals.loading")
    : waiting === 0 && view.counts.byFilter.all === 0 ? t("approvals.empty")
      : oldest ? t("approvals.waitingOldest", { count: waiting, age: agoText(oldest, now) }) : t("approvals.waiting", { count: waiting });
  const last = view?.last;
  const result = outcome?.lease === lease ? outcome.result : undefined;
  const alreadyShown = result?.ok && !!result.worktreePath && result.last?.actionId === last?.actionId;
  return <section className="stack">
    {last && (last.worktreePath
      ? !alreadyShown && <TakeOverNotice key={last.actionId} message={last.message} path={last.worktreePath} workspaceId={last.workspaceId} />
      : <UndoBanner last={last} onUndo={() => void undo(last)} busy={undoing} />)}
    {result && <ApprovalResultNotice result={result} />}
    <h2 className="h2" title={t("approvals.countDefinition")}>{header}</h2>
    <div role="group" aria-label={t("approvals.filters.label")}>
      <FilterPills value={filter} options={filters.map((value) => ({ value, label: t(`approvals.filters.${value}`) }))} onChange={select} />
    </div>
    {error && <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>
      {t(view ? "approvals.staleView" : "approvals.readFailed", { error })}
    </Banner>}
    {incomplete && <Banner tone="warn">
      <strong>{t("approvals.incomplete")}</strong>
      <ul>{view.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
    </Banner>}
    {handled && !handled.card && <Banner tone="warn">{t("approvals.hintUnresolved")}</Banner>}
    {openError && openError.lease === lease && <Banner tone="error">{openError.text}</Banner>}
    {!view && !error && <Spinner />}
    {view && !incomplete && !error && shown < total && <p className="small muted">{t("approvals.limit", { shown, total })}</p>}
    {view && !incomplete && !error && !cards.length && <Empty icon="clipboard">
      {filter === "all" ? t("approvals.emptyHint") : <span className="stack">{t("approvals.emptyFilter")}
        <Button size="sm" onClick={() => select("all")}>{t("approvals.showAll")}</Button>
      </span>}
    </Empty>}
    {cards.map((card) => <ApprovalCard key={`${card.id}:${card.revision}`} card={card} now={now} policy={direct}
      targetRef={handled?.card?.id === card.id ? target : undefined} onOpen={(link) => void open(card, link)} openBusy={!!opening}
      renderActions={(policy, links) => <ApprovalActions card={card} scope={scope} policy={policy} onResult={acceptResult} open={links} />} />)}
    {view && <ComingUpList {...view.comingUp} open={comingUp} onToggle={() => setComingUp((open) => !open)} />}
  </section>;
}
