import { t } from "../i18n";
import { Button } from "../kit";
import type { TabProps } from "./tabs";

export function GrantBadge({ visible, goTo }: Pick<TabProps, "goTo"> & { visible: boolean }) {
  return visible ? <Button size="sm" onClick={() => goTo("approvals")}>{t("approvals.grant.badge")}</Button> : null;
}
