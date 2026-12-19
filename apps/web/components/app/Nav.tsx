"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NavLink } from "@mantine/core";
import { IconBiz, IconChart, IconClock, IconMap, IconPipeline, IconPlus, IconTasks, IconTeam, IconTemplate, IconToday, IconUpload } from "./Icons";

const ITEMS = [
  { href: "/today", label: "Today", Icon: IconToday },
  { href: "/pipeline", label: "Pipeline", Icon: IconPipeline },
  { href: "/businesses", label: "Businesses", Icon: IconBiz },
  { href: "/tasks", label: "Tasks", Icon: IconTasks },
  { href: "/map", label: "Map", Icon: IconMap },
  // Sidebar only. Phones reach it from the account menu, since the bottom tabs show the first five.
  { href: "/performance", label: "Performance", Icon: IconChart },
];

export function SideNav({ badge }: { badge: number }) {
  const path = usePathname();
  return (
    <nav aria-label="App" className="space-y-1">
      {ITEMS.map(({ href, label, Icon }) => (
        <NavLink
          key={href}
          component={Link}
          href={href}
          label={label}
          leftSection={<Icon />}
          rightSection={href === "/today" && badge > 0 ? <span className="pill bg-accent text-accent-fg">{badge}</span> : null}
          active={isOn(path, href)}
          aria-current={isOn(path, href) ? "page" : undefined}
          variant="light"
          fw={600}
          style={{ borderRadius: "var(--radius-sm)" }}
        />
      ))}
    </nav>
  );
}

/** Setup pages for owners and managers, shown as a labeled section so they are easy to find. */
export const WORKSPACE_ITEMS = [
  { href: "/import", label: "Import from CSV", description: "Bring in a spreadsheet", Icon: IconUpload },
  { href: "/cadence", label: "Follow-up cadence", description: "When reminders come up", Icon: IconClock },
  { href: "/workflow", label: "Fulfillment workflow", description: "Demo to launch steps", Icon: IconTasks },
  { href: "/templates", label: "Message templates", description: "Texts and emails", Icon: IconTemplate },
  { href: "/team", label: "Team and waitlist", description: "People and visibility", Icon: IconTeam },
];

export function WorkspaceNav() {
  const path = usePathname();
  return (
    <nav aria-label="Workspace" className="mt-6 space-y-1">
      <p className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted">Workspace</p>
      {WORKSPACE_ITEMS.map(({ href, label, description, Icon }) => (
        <NavLink
          key={href}
          component={Link}
          href={href}
          label={label}
          description={description}
          leftSection={<Icon />}
          active={isOn(path, href)}
          aria-current={isOn(path, href) ? "page" : undefined}
          variant="light"
          fw={600}
          style={{ borderRadius: "var(--radius-sm)" }}
        />
      ))}
    </nav>
  );
}

const isOn = (path: string, href: string) => path === href || path.startsWith(href + "/");

export function BottomTabs({ badge, onAdd }: { badge: number; onAdd: () => void }) {
  const path = usePathname();
  const tab = (i: number) => {
    const { href, label, Icon } = ITEMS[i];
    const on = isOn(path, href);
    return (
      <Link key={href} href={href} aria-current={on ? "page" : undefined} className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${on ? "text-fg" : "text-muted"}`}>
        <Icon />
        {label}
        {href === "/today" && badge > 0 && <span className="absolute right-[22%] top-1 h-2 w-2 rounded-full bg-overdue" />}
      </Link>
    );
  };
  return (
    <nav aria-label="App" className="fixed inset-x-0 bottom-0 z-40 flex items-center border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
      {tab(0)}
      {tab(1)}
      <button type="button" onClick={onAdd} aria-label="New lead" className="mx-2 -mt-6 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-fg shadow-lg">
        <IconPlus />
      </button>
      {tab(2)}
      {tab(3)}
      {tab(4)}
    </nav>
  );
}
