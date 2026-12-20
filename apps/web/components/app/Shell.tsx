"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ActionIcon, Avatar, Menu, Text, UnstyledButton } from "@mantine/core";
import { authClient } from "../../lib/auth-client";
import { useToggleTheme } from "../Providers";
import { GroveLogo, GroveMark } from "../Logo";
import { BottomTabs, SideNav, WorkspaceNav } from "./Nav";
import { SETTINGS_GROUPS } from "./settingsGroups";
import { NewLeadDialog, ReminderDialog, type MemberOpt } from "./Dialogs";
import { CommandPalette, type PaletteBiz } from "./CommandPalette";
import { IconBell, IconChart, IconLogout, IconMail, IconPlus, IconSun } from "./Icons";

function ThemeToggle({ onToggle }: { onToggle: () => void }) {
  return (
    <ActionIcon variant="subtle" color="gray" size="lg" onClick={onToggle} aria-label="Switch light or dark">
      <IconSun />
    </ActionIcon>
  );
}

export function Shell({
  children,
  me,
  members,
  businesses,
  badge,
  today,
  workspaceName,
}: {
  children: React.ReactNode;
  me: { id: string; name: string; role: string };
  members: MemberOpt[];
  businesses: PaletteBiz[];
  badge: number;
  today: string;
  workspaceName: string;
}) {
  const router = useRouter();
  const toggleTheme = useToggleTheme();
  const [lead, setLead] = useState(false);
  const [rem, setRem] = useState(false);
  const [palette, setPalette] = useState(false);
  const openLead = useCallback(() => setLead(true), []);
  const openRem = useCallback(() => setRem(true), []);

  // Shortcut: "n" for a new lead when not typing.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement;
      if (t.closest("input,textarea,select,[contenteditable]")) return;
      if (e.key === "n" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setLead(true); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function signOut() {
    await authClient.signOut();
    router.replace("/login");
    router.refresh();
  }

  // Import is for owners and managers. The service checks this again on the server.
  const canImport = me.role === "owner" || me.role === "manager";
  const color = members.find((m) => m.id === me.id)?.color ?? "#4FB39C";

  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_1fr]">
      <aside className="sticky top-0 hidden h-screen flex-col border-r border-line bg-surface p-4 md:flex">
        <Link href="/today" className="mb-6 px-2" aria-label="Today"><GroveLogo /></Link>
        <SideNav badge={badge} />
        {canImport && <WorkspaceNav />}
        <div className="mt-auto space-y-2 border-t border-line pt-4">
          <p className="px-2 text-xs text-muted">{workspaceName}</p>
          <div className="flex items-center gap-1">
            <ThemeToggle onToggle={toggleTheme} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </aside>

      <div className="min-w-0 pb-24 md:pb-0">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-bg/90 px-4 backdrop-blur sm:px-6">
          <Link href="/today" className="md:hidden" aria-label="Today"><GroveMark size={26} /></Link>
          <button
            type="button"
            onClick={() => setPalette(true)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-left text-sm text-muted hover:text-fg sm:max-w-xs"
            aria-label="Search or jump (Ctrl K)"
          >
            <span className="truncate">Search or jump</span>
            <kbd className="ml-auto hidden rounded border border-line px-1.5 text-[11px] sm:inline">Ctrl K</kbd>
          </button>
          <div className="hidden flex-1 sm:block" />
          <button type="button" className="btn btn-soft btn-sm" onClick={() => setRem(true)}><IconBell /> <span className="hidden sm:inline">Reminder</span></button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setLead(true)}><IconPlus /> New lead</button>
          <div className="md:hidden"><ThemeToggle onToggle={toggleTheme} /></div>
          <Menu position="bottom-end" width={240} withinPortal>
            <Menu.Target>
              <UnstyledButton aria-label="Account and workspace menu" className="rounded-full">
                <Avatar radius="xl" size={32} styles={{ placeholder: { background: color, color: "#fff", fontWeight: 700 } }}>
                  {me.name.slice(0, 1).toUpperCase()}
                </Avatar>
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
              <div className="px-3 py-2">
                <Text size="sm" fw={700} truncate>{me.name}</Text>
                <Text size="xs" c="dimmed">{me.role.charAt(0).toUpperCase() + me.role.slice(1)} at {workspaceName}</Text>
              </div>
              {canImport && (
                <>
                  <Menu.Divider />
                  <Menu.Label>Workspace Settings</Menu.Label>
                  {SETTINGS_GROUPS.map(({ key, label, Icon }) => (
                    <Menu.Item key={key} component={Link} href={`/settings/${key}`} leftSection={<Icon />}>{label}</Menu.Item>
                  ))}
                </>
              )}
              <Menu.Divider />
              <Menu.Item component={Link} href="/performance" leftSection={<IconChart />}>Performance</Menu.Item>
              <Menu.Item component={Link} href="/email" leftSection={<IconMail />}>Email sending</Menu.Item>
              <Menu.Item leftSection={<IconSun />} onClick={toggleTheme}>Switch light or dark</Menu.Item>
              <Menu.Item leftSection={<IconLogout />} onClick={signOut}>Sign out</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </header>
        <main id="main-content" className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>

      <BottomTabs badge={badge} onAdd={() => setLead(true)} />
      <NewLeadDialog open={lead} onClose={() => setLead(false)} members={members} meId={me.id} />
      <ReminderDialog open={rem} onClose={() => setRem(false)} businesses={businesses} today={today} />
      <CommandPalette
        open={palette}
        onOpenChange={setPalette}
        businesses={businesses}
        canImport={canImport}
        onNewLead={openLead}
        onReminder={openRem}
        onTheme={toggleTheme}
      />
    </div>
  );
}
