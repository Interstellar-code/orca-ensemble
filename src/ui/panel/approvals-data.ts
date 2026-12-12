import type { ApprovalFilter, ApprovalsQuery } from "../../shared/views";
import { t } from "../i18n";
import { call } from "../orca";
import { selectorOf, type PanelScope, type UseTabBadge } from "./tabs";
import { usePolled } from "./use-polled";

const APPROVALS_POLL_MS = 15_000;
type Selector = { projectId: string } | { allProjects: true };
type ReadOptions = Pick<ApprovalsQuery, "filter" | "limit" | "cardId">;

const scopeKey = (selector: Selector) => "allProjects" in selector ? "all" : `project:${selector.projectId}`;

export async function readApprovals(selector: Selector, query: ReadOptions) {
  const view = await call("approvals", { ...selector, ...query });
  const all = "allProjects" in selector;
  if (view.scope.allProjects !== all || view.scope.projectId !== (all ? null : selector.projectId)) {
    throw new Error(t("approvals.incomplete"));
  }
  return view;
}

export function useApprovals(scope: PanelScope, filter: ApprovalFilter) {
  const selector = selectorOf(scope);
  return usePolled(selector ? `${scopeKey(selector)}:${filter}` : null,
    () => readApprovals(selector!, { filter }), APPROVALS_POLL_MS);
}

export const useApprovalsBadge: UseTabBadge = (scope) => {
  const selector = selectorOf(scope);
  const { value, error } = usePolled(selector ? scopeKey(selector) : null, async () => {
    const view = await readApprovals(selector!, { filter: "all", limit: 1 });
    return view.problems.length === 0 ? view.counts.waitingOnYou : null;
  }, APPROVALS_POLL_MS);
  return error !== null || !value ? null : { count: value, tone: "warn" };
};
