import type { CommitmentStatus } from "@grove/core";

/** Pill label and colors for a commitment's status. Shared by the server page and the client editor. */
export const STATUS_PILL: Record<CommitmentStatus, { label: string; cls: string }> = {
  done: { label: "Done", cls: "bg-accent text-accent-fg" },
  open: { label: "Open", cls: "bg-surface-2" },
  overdue: { label: "Overdue", cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" },
  removed: { label: "Removed", cls: "bg-surface-2 text-muted line-through" },
};
