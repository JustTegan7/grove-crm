import type { Metadata } from "next";
import Link from "next/link";
import {
  FOLLOW_UP_LABELS,
  MISSING_FIELDS,
  MISSING_LABELS,
  TIERS,
  clearSmartFilters,
  hasSmartFilters,
  leadFiltersQuery,
  parseLeadFilters,
  toggleMissing,
  type FollowUp,
  type LeadFilters,
  type MissingField,
} from "@grove/core";
import { getCtx, canSeeAll } from "../../../lib/services/ctx";
import { countGaps, listContacts } from "../../../lib/services/contacts";
import { loadMembers, loadStages } from "../../../lib/services/workspace";
import { DuePill } from "../../../components/app/TaskRow";
import { BulkAutoEmail } from "../../../components/app/SendEmail";
import { workspaceAutoEmail } from "../../../lib/services/autoEmail";

export const metadata: Metadata = { title: "Businesses" };

const FOLLOW_UP_CHIPS: FollowUp[] = ["overdue", "today", "week", "none"];

function Chip({ href, on, label, count }: { href: string; on: boolean; label: string; count?: number }) {
  return (
    <Link href={href} aria-pressed={on} className="chip" scroll={false}>
      {label}
      {count != null && <span className="count">{count}</span>}
    </Link>
  );
}

/** What a row is missing, shown under the name so gaps are visible without filtering. */
function gapsOf(r: { address: string | null; phone: string | null; email: string | null; contactName: string | null }): MissingField[] {
  const out: MissingField[] = [];
  if (!r.address?.trim()) out.push("address");
  if (!r.phone?.trim()) out.push("phone");
  if (!r.email?.trim()) out.push("email");
  if (!r.contactName?.trim()) out.push("contactName");
  return out;
}

const SHORT_GAP: Partial<Record<MissingField, string>> = { address: "address", phone: "phone", email: "email", contactName: "contact" };

export default async function BusinessesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getCtx();
  const [stages, members] = await Promise.all([loadStages(ctx.workspace.id), loadMembers(ctx.workspace.id)]);
  const parsed = parseLeadFilters(await searchParams);
  const f: LeadFilters = {
    ...parsed,
    stageId: parsed.stageId && stages.some((s) => s.id === parsed.stageId) ? parsed.stageId : undefined,
    ownerId: parsed.ownerId && members.some((m) => m.id === parsed.ownerId) ? parsed.ownerId : undefined,
  };
  const [rows, gaps, autoOn] = await Promise.all([listContacts(ctx, f), countGaps(ctx), workspaceAutoEmail(ctx)]);
  const canImport = ctx.role === "owner" || ctx.role === "manager";
  const showOwner = canSeeAll(ctx) && members.length > 1;
  const href = (next: LeadFilters) => `/businesses${leadFiltersQuery(next)}`;
  const filtered = hasSmartFilters(f) || Boolean(f.q);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold">Businesses</h1>
        {canImport && <Link href="/import" className="btn btn-soft btn-sm">Import from CSV</Link>}
      </div>

      <form className="mt-4 flex flex-wrap gap-2" role="search">
        {/* Keep chip filters when the form is submitted. */}
        {f.missing.length > 0 && <input type="hidden" name="missing" value={f.missing.join(",")} />}
        {f.match === "any" && <input type="hidden" name="match" value="any" />}
        {f.followUp && <input type="hidden" name="due" value={f.followUp} />}
        {f.pinNotFound && <input type="hidden" name="pin" value="notfound" />}
        <label htmlFor="q" className="sr-only">Search</label>
        <input id="q" name="q" defaultValue={f.q} placeholder="Search name, niche, contact, phone, email, address" className="input min-w-0 flex-1 sm:max-w-sm" />
        <label htmlFor="stage" className="sr-only">Stage</label>
        <select id="stage" name="stage" defaultValue={f.stageId ?? ""} className="input w-auto">
          <option value="">All stages</option>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        {showOwner && (
          <>
            <label htmlFor="owner" className="sr-only">Assigned to</label>
            <select id="owner" name="owner" defaultValue={f.ownerId ?? ""} className="input w-auto">
              <option value="">Everyone</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.id === ctx.userId ? "Me" : m.name}</option>)}
            </select>
          </>
        )}
        <label htmlFor="tier" className="sr-only">Plan</label>
        <select id="tier" name="tier" defaultValue={f.tier ?? ""} className="input w-auto">
          <option value="">Any plan</option>
          {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <label htmlFor="sort" className="sr-only">Sort</label>
        <select id="sort" name="sort" defaultValue={f.sort} className="input w-auto">
          <option value="next">Next follow-up</option>
          <option value="name">Name</option>
          <option value="recent">Newest first</option>
        </select>
        <button className="btn btn-soft">Filter</button>
      </form>

      <div className="mt-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-24 shrink-0 text-xs font-semibold uppercase tracking-wider text-muted">Missing</span>
          {MISSING_FIELDS.map((m) => (
            <Chip key={m} href={href(toggleMissing(f, m))} on={f.missing.includes(m)} label={MISSING_LABELS[m]} count={gaps?.[m]} />
          ))}
          <Chip href={href({ ...f, pinNotFound: !f.pinNotFound })} on={f.pinNotFound} label="Not found on map" count={gaps?.pinNotFound} />
          {f.missing.length > 1 && (
            <span className="ml-1 inline-flex overflow-hidden rounded-full border border-line text-xs font-semibold">
              <Link href={href({ ...f, match: "all" })} scroll={false} className={`px-2.5 py-1 ${f.match === "all" ? "bg-surface-2" : "text-muted"}`}>Missing all</Link>
              <Link href={href({ ...f, match: "any" })} scroll={false} className={`px-2.5 py-1 ${f.match === "any" ? "bg-surface-2" : "text-muted"}`}>Missing any</Link>
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-24 shrink-0 text-xs font-semibold uppercase tracking-wider text-muted">Follow-up</span>
          {FOLLOW_UP_CHIPS.map((d) => (
            <Chip
              key={d}
              href={href({ ...f, followUp: f.followUp === d ? undefined : d })}
              on={f.followUp === d}
              label={FOLLOW_UP_LABELS[d]}
              count={d === "overdue" ? gaps?.overdue : d === "none" ? gaps?.none : undefined}
            />
          ))}
        </div>
      </div>

      <div className="mt-4 flex items-center gap-3 text-sm text-muted">
        <span>
          {rows.length === 500 ? "500+" : rows.length} {rows.length === 1 ? "business" : "businesses"}
          {filtered && gaps ? ` of ${gaps.total}` : ""}
        </span>
        {hasSmartFilters(f) && (
          <Link href={href(clearSmartFilters(f))} className="font-semibold text-fg underline" scroll={false}>Clear filters</Link>
        )}
        {autoOn != null && rows.length > 0 && <BulkAutoEmail ids={rows.map((r) => r.id)} />}
      </div>

      {rows.length === 0 ? (
        <div className="card mt-3 p-10 text-center text-muted">
          {filtered ? (
            <p>No businesses match that.</p>
          ) : (
            <>
              <p>No businesses yet. Press New lead to add your first one.</p>
              {canImport && (
                <p className="mt-3">
                  Already tracking leads in a spreadsheet? <Link href="/import" className="font-semibold text-fg underline">Import them from a CSV</Link>.
                </p>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="card mt-3 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wider text-muted">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="hidden px-4 py-3 md:table-cell">Contact</th>
                <th className="hidden px-4 py-3 md:table-cell">Phone</th>
                <th className="px-4 py-3">Stage</th>
                <th className="hidden px-4 py-3 sm:table-cell">Owner</th>
                <th className="px-4 py-3">Next</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = stages.find((x) => x.id === r.stageId);
                const m = members.find((x) => x.id === r.ownerId);
                const rowGaps = gapsOf(r);
                return (
                  <tr key={r.id} className="border-b border-line last:border-0 hover:bg-surface-2">
                    <td className="px-4 py-3">
                      <Link href={`/businesses/${r.id}`} className="font-semibold hover:underline">{r.name}</Link>
                      {r.niche && <p className="text-xs text-muted">{r.niche}</p>}
                      {autoOn && r.email?.trim() && !r.autoEmail && <p className="mt-1"><span className="pill bg-surface-2 text-xs">Automatic emails off</span></p>}
                      {rowGaps.length > 0 && (
                        <p className="mt-1 flex flex-wrap gap-1">
                          <span className="pill gap-pill">No {rowGaps.map((g) => SHORT_GAP[g]).join(", ")}</span>
                        </p>
                      )}
                    </td>
                    <td className="hidden px-4 py-3 text-muted md:table-cell">
                      {r.contactName}
                      {r.contactRole && <span className="block text-xs">{r.contactRole}</span>}
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">{r.phone && <a href={`tel:${r.phone}`} className="hover:underline">{r.phone}</a>}</td>
                    <td className="px-4 py-3">
                      {s && (
                        <span className="pill bg-surface-2">
                          <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                          {s.label}
                        </span>
                      )}
                    </td>
                    <td className="hidden px-4 py-3 text-muted sm:table-cell">{r.unclaimed ? "Unclaimed" : m?.name}</td>
                    <td className="px-4 py-3">{r.nextDue ? <DuePill due={r.nextDue} today={ctx.today} /> : <span className="text-xs text-muted">None</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
