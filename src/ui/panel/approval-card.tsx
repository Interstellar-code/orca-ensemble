import { type CSSProperties, type ReactNode, type Ref } from "react";
import type { ApprovalAction, ApprovalCard as Card, ApprovalKind, ApprovalLink } from "../../shared/views";
import { t } from "../i18n";
import { Button, Icon } from "../kit";
import { durationText } from "../run/common";

export type ApprovalDisposition = { kind: "dispatch" }
  | { kind: "handoff"; goTo(): void }
  | { kind: "disabled"; reason: string };
export type ApprovalPolicy = (action: ApprovalAction) => ApprovalDisposition;

const KIND: Record<ApprovalKind, readonly [icon: string, tone: string]> = {
  brief: ["file-text", "var(--c-brief)"],
  "plan-gate": ["clipboard", "var(--c-plans)"],
  "release-gate": ["merge", "var(--c-board)"],
  "generic-gate": ["clipboard", "var(--c-plans)"],
  "ui-check": ["eye", "var(--c-tasks)"],
  escalation: ["alert", "var(--bad)"],
  decision: ["help", "var(--c-reports)"],
  route: ["split", "var(--c-split)"],
};

export function retryLabel(card: Card): string {
  return card.actions.find(({ name }) => name === "retry")?.label ?? t("approvals.actions.retry");
}

export function approvalActionLabel(card: Card, action: ApprovalAction): string {
  if (action.name === "retry") return retryLabel(card);
  if (action.name === "approve" && card.kind === "release-gate" && card.continuation?.kind === "ship") {
    return t("approvals.actions.released");
  }
  if (action.name === "route") return t("approvals.actions.route");
  return action.label;
}

function waitingMs(card: Card, now: number): number {
  return Math.max(0, now - Date.parse(card.since));
}

function Header({ card, now }: { card: Card; now: number }) {
  const [icon, tone] = KIND[card.kind];
  return <span className="row">
    <span className="tile" style={{ "--tone": tone } as CSSProperties}><Icon name={icon} /></span>
    <span className="grow tiny muted">
      <strong style={{ color: tone }}>{t(`approvals.kinds.${card.kind}`)}</strong>
      {card.where.text && <> · {card.where.text}</>}
    </span>
    <span className="tiny muted" style={{ whiteSpace: "nowrap" }}>{t("approvals.cardAge", { age: durationText(waitingMs(card, now)) })}</span>
  </span>;
}

function briefSummary(card: Card): string {
  const brief = card.brief;
  if (!brief) return card.summary;
  const goal = t("approvals.briefGoal", { goal: brief.goal });
  return `${goal.replace(/\.?$/, ".")} ${[
    t("approvals.acceptance", { count: brief.acceptance }),
    t("approvals.briefRoles", { roles: brief.roles.join(", ") }),
    t("approvals.briefTasks", { count: brief.tasks }),
  ].join(" · ")}.`;
}

function CardDetail({ card }: { card: Card }) {
  switch (card.kind) {
    case "brief":
      return <span className="small muted">{briefSummary(card)}</span>;
    case "plan-gate":
    case "release-gate":
    case "generic-gate": {
      const continuation = card.continuation;
      return <>
        <span className="small muted">{card.summary}</span>
        {card.plan && <code className="muted">{card.plan.path}</code>}
        {continuation && <span className="tiny muted">{t(`approvals.continuation.${continuation.kind}`,
          continuation.kind === "ship" ? undefined : { target: continuation.label })}</span>}
      </>;
    }
    case "escalation": {
      const retry = card.escalation?.retry;
      return <span className="small muted" title={retry ? card.actions.find(({ name }) => name === "retry")?.why ?? undefined : undefined}>{card.summary}</span>;
    }
    case "decision":
      return <>
        <span className="small muted">{card.decision?.question ?? card.summary}</span>
        {card.decision?.point && <span className="tiny muted">{card.decision.point}</span>}
      </>;
    case "route":
      return <span className="small muted">{card.summary}</span>;
    case "ui-check":
      return <>
        {card.summary && <span className="small muted">{card.summary}</span>}
        {!!card.evidence?.items.length && <span className="row" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          {card.evidence.items.map(({ id }, index) => <span key={id} className="card inset tiny muted"
            style={{ aspectRatio: "16 / 10", display: "grid", placeItems: "center", padding: 0 }}>{t("approvals.shot", { number: index + 1 })}</span>)}
        </span>}
      </>;
  }
}

function OpenLinks({ links, onOpen, disabled }: { links: ApprovalLink[]; onOpen(link: ApprovalLink): void; disabled?: boolean }) {
  const [first, ...more] = links.filter(({ kind }) => kind !== "item");
  if (!first) return null;
  return <>
    <Button size="sm" icon="external" onClick={() => onOpen(first)} disabled={disabled}>{t("approvals.actions.open")}</Button>
    {more.length > 0 && <details>
      <summary className="small">{t("approvals.actions.more")}</summary>
      <span className="stack">
        {more.map((link) => <Button key={link.kind} size="sm" onClick={() => onOpen(link)} disabled={disabled}>{link.label}</Button>)}
      </span>
    </details>}
  </>;
}

export function ApprovalCard({ card, now, policy, onOpen, renderActions, targetRef, openBusy }: {
  card: Card; now: number; policy: ApprovalPolicy; onOpen(link: ApprovalLink): void;
  renderActions(policy: ApprovalPolicy, open: ReactNode): ReactNode;
  targetRef?: Ref<HTMLElement>; openBusy?: boolean;
}) {
  const aged = waitingMs(card, now) > 3_600_000;
  const tone = KIND[card.kind][1];
  return <article aria-label={card.title} tabIndex={-1} ref={targetRef} className="card stack" style={{
    overflowWrap: "anywhere",
    ...(aged && { borderColor: `color-mix(in srgb, ${tone} 40%, var(--border))`, background: `color-mix(in srgb, ${tone} 6%, var(--card))` }),
  }}>
    <Header card={card} now={now} />
    <strong>{card.title}</strong>
    <CardDetail card={card} />
    {renderActions(policy, <OpenLinks links={card.links} onOpen={onOpen} disabled={openBusy} />)}
  </article>;
}

/** Overview navigation only; no owner policy, action callbacks, or worker imports. */
export function ApprovalCardCompact({ card, now, onOpen }: { card: Card; now: number; onOpen(): void }) {
  const context = [card.run?.team, card.project.name].filter(Boolean).join(" · ");
  return <button type="button" className="card click stack" onClick={onOpen} style={{ textAlign: "start", overflowWrap: "anywhere", width: "100%" }}>
    <Header card={card} now={now} />
    <strong>{card.title}</strong>
    {context && <span className="tiny muted">{context}</span>}
    <CardDetail card={card} />
  </button>;
}
