import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCtx } from "../../../../lib/services/ctx";
import { SETTINGS_GROUPS } from "../../../../components/app/settingsGroups";

export async function generateMetadata({ params }: { params: Promise<{ group: string }> }): Promise<Metadata> {
  const { group } = await params;
  return { title: SETTINGS_GROUPS.find((g) => g.key === group)?.label ?? "Workspace Settings" };
}

export default async function SettingsGroupPage({ params }: { params: Promise<{ group: string }> }) {
  const [ctx, { group }] = await Promise.all([getCtx(), params]);
  const g = SETTINGS_GROUPS.find((x) => x.key === group);
  if (!g) notFound();
  if (ctx.role === "salesperson") {
    return <p className="card p-10 text-center text-muted">Only owners and managers can change workspace settings.</p>;
  }
  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <Link href="/settings" className="text-sm text-muted hover:text-fg">Workspace Settings</Link>
        <h1 className="text-3xl font-bold">{g.label}</h1>
        <p className="mt-1 text-sm text-muted">{g.description}</p>
      </div>
      <ul className="card divide-y divide-line">
        {g.links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="flex items-center justify-between gap-3 p-4 hover:bg-bg">
              <span>
                <span className="block font-semibold">{l.label}</span>
                <span className="block text-sm text-muted">{l.description}</span>
              </span>
              <span aria-hidden className="text-muted">›</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
