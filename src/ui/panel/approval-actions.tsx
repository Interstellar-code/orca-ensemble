import { useContext, useRef, useState, type ReactNode } from "react";
import type { ApprovalAction, ApprovalCard, ApprovalResult } from "../../shared/views";
import { t } from "../i18n";
import { Banner, Button, Field } from "../kit";
import { call, callOwner } from "../orca";
import { approvalActionLabel, type ApprovalPolicy } from "./approval-card";
import { selectorOf, type PanelScope } from "./tabs";
import { ScopeLease } from "./use-polled";

export type ActionOutcome = ApprovalResult | { ok: false; error: "unknown"; message: string };

export function ApprovalActions({ card, scope, policy, onResult, open }: {
  card: ApprovalCard;
  scope: PanelScope;
  policy: ApprovalPolicy;
  onResult(result: ActionOutcome): void;
  open: ReactNode;
}) {
  const lease = useContext(ScopeLease);
  const [sendBack, setSendBack] = useState(false);
  const [note, setNote] = useState("");
  const [route, setRoute] = useState("");
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const destination = route === "" ? undefined : card.route?.choices[Number(route)];

  const dispatch = async (action: ApprovalAction) => {
    if (inFlight.current || !action.enabled || policy(action).kind !== "dispatch") return;
    if (action.name === "take-over" && !window.confirm(t("approvals.actions.takeOverConfirm", { title: card.title }))) return;
    const changes = note.trim();
    if (action.name === "send-back" && !changes || action.name === "route" && !destination) return;
    const selector = selectorOf(scope);
    if (!selector || !lease || lease.aborted) return;
    const ref = { ...selector, cardId: card.id, revision: card.revision };
    inFlight.current = true;
    setBusy(true);
    let result: ActionOutcome;
    try {
      switch (action.name) {
        case "confirm-brief": result = await callOwner("confirmBriefCard", ref); break;
        case "approve": result = await callOwner("approveCard", ref); break;
        case "send-back": result = await callOwner("sendBackCard", { ...ref, note: changes }); break;
        case "retry": result = await callOwner("retryCard", ref); break;
        case "take-over": result = await callOwner("takeOverCard", ref); break;
        case "answer-yes":
        case "answer-no": result = await callOwner("answerDecision", { ...ref, answer: action.name === "answer-yes" ? "yes" : "no" }); break;
        case "route": {
          if (!destination) return;
          const { workstream, block } = destination;
          result = await callOwner("routeCard", { ...ref, destination: { workstream, block } });
          break;
        }
      }
    } catch {
      result = { ok: false, error: "unknown", message: t("approvals.unknownOutcome") };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    if (lease.aborted) return;
    setSendBack(false);
    if (result.ok) setNote("");
    onResult(result);
  };

  const sendBackAction = card.actions.find(({ name }) => name === "send-back");
  return <>
    {card.route && card.actions.some((action) => action.name === "route" && action.enabled && policy(action).kind === "dispatch") &&
      <Field label={t("approvals.actions.destination")}>
        <select className="select" value={route} onChange={(event) => setRoute(event.target.value)} disabled={busy}>
          <option value="">{t("approvals.actions.chooseDestination")}</option>
          {card.route.choices.map((choice, index) => <option key={index} value={index}>{choice.label}</option>)}
        </select>
      </Field>}
    <div className="row wrap" aria-busy={busy}>
      {card.actions.map((action, index) => {
        const disposition = policy(action);
        const why = !action.enabled ? action.why : disposition.kind === "disabled" ? disposition.reason : null;
        const disabled = busy || !action.enabled || disposition.kind === "disabled" ||
          (disposition.kind === "dispatch" && action.name === "route" && !destination);
        return <span key={action.name} className="stack" style={index === 0 ? { flex: 1 } : undefined}>
          <Button size="sm" variant={index === 0 ? "primary" : undefined} block={index === 0} disabled={disabled} onClick={() => {
            if (disposition.kind === "handoff") disposition.goTo();
            else if (action.name === "send-back") setSendBack(true);
            else void dispatch(action);
          }}>{approvalActionLabel(card, action)}</Button>
          {why && <span className="tiny muted">{why}</span>}
        </span>;
      })}
      {open}
    </div>
    {sendBack && sendBackAction && policy(sendBackAction).kind === "dispatch" && <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      void dispatch(sendBackAction);
    }}>
      <Field label={t("approvals.actions.note")} hint={t("approvals.actions.noteHint")}>
        <textarea className="textarea" rows={3} value={note} onChange={(event) => setNote(event.target.value)} disabled={busy} autoFocus />
      </Field>
      <div className="row wrap">
        <button type="submit" className="btn primary sm" disabled={busy || !note.trim()}>{t("approvals.actions.send-back")}</button>
        <Button size="sm" onClick={() => setSendBack(false)} disabled={busy}>{t("approvals.actions.cancel")}</Button>
      </div>
    </form>}
  </>;
}

export function ApprovalResultNotice({ result }: { result: ActionOutcome }) {
  if (!result.ok) return <Banner tone="error">{result.message || t(`approvals.refusals.${result.error}`)}</Banner>;
  const confirmation = result.briefConfirmation;
  const partial = confirmation && (!confirmation.saved || !confirmation.notified || !confirmation.started);
  return <div className="stack" role="status">
    {result.worktreePath ? <TakeOverNotice key={result.last?.actionId ?? result.worktreePath} result={result} path={result.worktreePath} /> :
      <Banner tone={partial ? "warn" : "info"}>{confirmation ? [
        t(confirmation.saved ? "approvals.briefResult.saved" : "approvals.briefResult.notSaved"),
        t(confirmation.notified ? "approvals.briefResult.notified" : "approvals.briefResult.notNotified"),
        t(confirmation.started ? "approvals.briefResult.started" : "approvals.briefResult.notStarted"),
      ].join(" ") : result.message}</Banner>}
  </div>;
}

function TakeOverNotice({ result, path }: { result: Extract<ApprovalResult, { ok: true }>; path: string }) {
  const lease = useContext(ScopeLease);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string }>();
  const open = async () => {
    if (!lease || lease.aborted || busy) return;
    setBusy(true);
    setStatus(undefined);
    try {
      const response = await call("openWorktree", { workspaceId: result.workspaceId, path });
      if (!response.ok) setStatus({ error: true, message: t("approvals.takeOver.openFailed", { error: response.error }) });
    } catch (error) {
      setStatus({ error: true, message: t("approvals.takeOver.openFailed", { error: error instanceof Error ? error.message : String(error) }) });
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setStatus({ error: false, message: t("approvals.takeOver.copied") });
    } catch {
      setStatus({ error: true, message: t("approvals.takeOver.copyFailed") });
    }
  };
  const failures = result.cleanupFailures ?? [];
  return <Banner tone={failures.length ? "warn" : "info"}>
    <div className="stack">
      <strong>{result.message}</strong>
      {failures.length > 0 && <span>{t("approvals.takeOver.cleanup")} {failures.join("; ")}</span>}
      <span>{t("approvals.takeOver.worktree")}: <code>{path}</code></span>
      <span className="row wrap">
        <Button size="sm" disabled={busy} onClick={() => void open()}>{t("approvals.takeOver.openEditor")}</Button>
        <Button size="sm" onClick={() => void copy()}>{t("approvals.takeOver.copyPath")}</Button>
      </span>
      {status && <span role={status.error ? "alert" : undefined}>{status.message}</span>}
    </div>
  </Banner>;
}
