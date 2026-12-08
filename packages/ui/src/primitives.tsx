"use client";
import { DmButton } from "./actions";
import { ToastScope } from "./save-toast";
import { ActionFeedback } from "./action-feedback";
import { DmHeading } from "./heading";
import { Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Tag, Tooltip, type DropdownProps } from "@fluentui/react-components";
import { Dismiss24Regular } from "@fluentui/react-icons/svg/dismiss";
import { FeedbackSurface } from "./feedback-surface";
import type { ReactNode } from "react";
function joinClasses(...classes: Array<string | undefined>) {
  return classes.filter(Boolean).join(" ");
}

/** Open selector lists below their trigger and fit the available viewport. */
export const dmDropdownPositioning: DropdownProps["positioning"] = {
  position: "below",
  align: "start",
  strategy: "fixed",
  pinned: true,
  fallbackPositions: [],
  autoSize: "height",
  matchTargetSize: "width",
  overflowBoundaryPadding: 8,
};

/** Shared modal contract with Fluent focus trap, Escape handling and labelled title. */
export function DmDialog({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  children,
  actions,
  mobileFullscreen = false,
  unmountOnClose = true,
  size = "default",
  footer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  actions?: ReactNode;
  mobileFullscreen?: boolean;
  unmountOnClose?: boolean;
  size?: "default" | "wide" | "calendar";
  footer?: ReactNode;
}) {
  return (
    <Dialog open={open} unmountOnClose={unmountOnClose} onOpenChange={(_, data) => onOpenChange(data.open)} surfaceMotion={onClosed ? { onMotionFinish: (_, data) => { if (data.direction === "exit") onClosed(); } } : undefined}>
      <DialogSurface className={joinClasses("dm-dialog-surface", size === "wide" ? "dm-dialog-wide" : size === "calendar" ? "dm-dialog-calendar" : undefined, mobileFullscreen ? "dm-dialog-mobile-fullscreen" : undefined)}>
        <DialogBody>
          <ToastScope />
          <DialogTitle
            action={
              <DmButton
                appearance="subtle"
                icon={<Dismiss24Regular />}
                aria-label="Закрыть окно"
                onClick={() => onOpenChange(false)}
              />
            }
          >
            {title}
          </DialogTitle>
          <DialogContent className="dm-dialog-content">
            {description ? (
              <p className="dm-dialog-description">{description}</p>
            ) : null}
            {children}
          </DialogContent>
          {actions || footer ? <DialogActions>{footer ? <div className="dm-dialog-footer">{footer}<div className="dm-dialog-footer-actions">{actions}</div></div> : actions}</DialogActions> : null}
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export type DmTableColumn = {
  key: string;
  label: ReactNode;
};

/** Shared responsive table shell for dense operational data. */
export function DmTable({
  caption,
  columns,
  children,
  className,
}: {
  caption: string;
  columns: DmTableColumn[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="mp-table-wrap">
      <table className={joinClasses("mp-table", "dm-table", className)}>
        <caption className="dm-sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th scope="col" key={column.key}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function DmFeedback({
  tone = "info",
  title,
  description,
  icon,
  action,
  details,
  alert,
  presentation,
}: {
  tone?: "success" | "warning" | "danger" | "info" | "neutral";
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
  details?: ReactNode;
  alert?: boolean;
  presentation?: "inline" | "toast" | "note" | "page";
}) {
  if (presentation === "toast" || (presentation == null && (tone === "success" || tone === "danger"))) {
    return <ActionFeedback tone={tone} title={title} description={description} action={action} />;
  }
  return <FeedbackSurface {...{ tone, title, description, icon, action, details, alert, presentation }} />;
}

/** Explicit reprice/stock/conflict state. Never hide a blocking change in a toast. */
export function DmConflictState({
  tone = "warning",
  title,
  description,
  icon,
  action,
  blocking = true,
}: {
  tone?: "warning" | "danger" | "neutral" | "success";
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
  blocking?: boolean;
}) {
  return (
    <DmFeedback
      presentation="inline"
      tone={tone}
      title={title}
      description={description}
      icon={icon}
      action={action}
      alert={blocking}
    />
  );
}

export function PageHeader({
  hideHeading = false,
  eyebrow,
  title,
  description,
  descriptionAsHelp = false,
  actions,
}: {
  hideHeading?: boolean;
  eyebrow?: string;
  title: string;
  description?: string;
  descriptionAsHelp?: boolean;
  actions?: ReactNode;
}) {
  return (
    <div className="mp-page-header">
      {!hideHeading ? <div>
        {eyebrow ? <span className="mp-eyebrow">{eyebrow}</span> : null}
        {descriptionAsHelp ? <DmHeading inline level={1} title={title} description={description} /> : <h1>{title}</h1>}
        {description && !descriptionAsHelp ? <p>{description}</p> : null}
      </div> : null}
      {actions ? <div className="mp-page-actions">{actions}</div> : null}
    </div>
  );
}

export function Metric({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: ReactNode;
  detail?: string;
  icon?: ReactNode;
}) {
  return (
    <article className="mp-metric">
      <span className="mp-metric-icon" aria-hidden="true">
        {icon}
      </span>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        {detail ? <small>{detail}</small> : null}
      </div>
    </article>
  );
}

type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

export function StatusTag({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: StatusTone;
}) {
  const appearance = tone === "neutral" ? "outline" : "filled";
  const color =
    tone === "danger"
      ? "danger"
      : tone === "warning"
        ? "warning"
        : tone === "success"
          ? "success"
          : "brand";
  return (
    <Tag
      className={`mp-status mp-status-${tone}`}
      appearance={appearance}
      shape="rounded"
      size="small"
      {...(tone === "neutral" ? {} : { color })}
    >
      {children}
    </Tag>
  );
}

export { LoadingState } from "./loading-state";

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="mp-state mp-empty">
      <span aria-hidden="true">{icon}</span>
      <strong>{title}</strong>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function ErrorState({
  title = "Не удалось загрузить данные",
  description,
  action,
  presentation = "toast",
}: {
  title?: string;
  description: string;
  action?: ReactNode;
  presentation?: "inline" | "toast" | "page";
}) {
  if (presentation === "toast") return <ActionFeedback tone="error" title={title} description={description} action={action} />;
  return <DmFeedback presentation={presentation} tone="danger" alert title={title} description={description} action={action} />;
}

export function Section({
  title,
  description,
  descriptionAsHelp = false,
  action,
  children,
  className = "",
}: {
  title?: string;
  description?: string;
  descriptionAsHelp?: boolean;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`mp-section ${className}`.trim()}>
      {title || description || action ? (
        <header>
          <div>
            {title ? descriptionAsHelp ? <DmHeading inline title={title} description={description} /> : <h2>{title}</h2> : null}
            {description && (!descriptionAsHelp || !title) ? <p>{description}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}
