import type { Metadata } from "next";
import Link from "next/link";
import { getCtx } from "../../../lib/services/ctx";
import { SETTINGS_GROUPS } from "../../../components/app/settingsGroups";

export const metadata: Metadata = { title: "Workspace Settings" };

export default async function SettingsPage() {
  const ctx = await getCtx();
  if (ctx.role === "salesperson") {
    return (
      <div>
        <h1 className="text-3xl font-bold">Workspace Settings</h1>
        <p className="card mt-6 p-10 text-center text-muted">Only owners and managers can change workspace settings.</p>
      </div>
    );
  }
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Workspace Settings</h1>
        <p className="mt-1 text-sm text-muted">Set these up once. Day to day work happens on Today.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {SETTINGS_GROUPS.map(({ key, label, description, Icon }) => (
          <Link key={key} href={`/settings/${key}`} className="card flex items-start gap-3 p-5 hover:border-primary">
            <span className="mt-0.5 text-muted"><Icon /></span>
            <span>
              <span className="block font-bold">{label}</span>
              <span className="block text-sm text-muted">{description}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
