import type { ComponentType } from "react";
import { IconBiz, IconClock, IconTasks, IconTeam, IconUpload } from "./Icons";

export type SettingsLink = { href: string; label: string; description: string };
export type SettingsGroup = { key: string; label: string; description: string; Icon: ComponentType; links: SettingsLink[] };

/**
 * Workspace Settings, grouped. Each group points at the existing pages, so every older address keeps working.
 * Owners and managers only; the pages check the role again on the server.
 */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    key: "process",
    label: "Business process",
    description: "How work moves from signed to launched",
    Icon: IconTasks,
    links: [{ href: "/workflow", label: "Fulfillment workflow", description: "Phases, steps, who does them and when they are due" }],
  },
  {
    key: "outreach",
    label: "Outreach and templates",
    description: "Follow-ups, automatic email and messages",
    Icon: IconClock,
    links: [
      { href: "/cadence", label: "Follow-up cadence", description: "When reminders come up for new leads and clients" },
      { href: "/templates", label: "Message templates", description: "Texts and emails your team sends" },
      { href: "/email", label: "Automatic email and footer", description: "Sending switch, opt-out footer and replies" },
    ],
  },
  {
    key: "packages",
    label: "Packages and services",
    description: "Packages, add-ons and what each one includes",
    Icon: IconBiz,
    links: [
      { href: "/workflow#packages", label: "Packages", description: "The packages a business can be on" },
      { href: "/workflow#add-ons", label: "Add-ons", description: "Extras that add their own steps" },
    ],
  },
  {
    key: "team",
    label: "Team and permissions",
    description: "People, roles and who sees what",
    Icon: IconTeam,
    links: [{ href: "/team", label: "Team and visibility", description: "Invites, roles, visibility and the waitlist" }],
  },
  {
    key: "integrations",
    label: "Integrations and imports",
    description: "Google, spreadsheets and outside tools",
    Icon: IconUpload,
    links: [
      { href: "/email", label: "Google and Gmail", description: "Connect accounts and check for replies" },
      { href: "/import", label: "Import from CSV", description: "Bring in a spreadsheet of leads" },
    ],
  },
];

/** Every route a settings group owns, so the sidebar section opens itself on those pages. */
export const SETTINGS_ROUTES = ["/settings", ...new Set(SETTINGS_GROUPS.flatMap((g) => g.links.map((l) => l.href.split("#")[0])))];
