import type { Metadata } from "next";
import Link from "next/link";
import { getEmailSettings } from "../../../lib/services/autoEmail";
import { AutoEmailSwitch } from "../../../components/app/AutoEmail";
import { getCtx } from "../../../lib/services/ctx";
import { getCadenceSettings } from "../../../lib/services/cadence";
import { CadenceEditor, StageTimingEditor } from "../../../components/app/CadenceEditor";

export const metadata: Metadata = { title: "Follow-up cadence" };

export default async function CadencePage() {
  const ctx = await getCtx();
  if (ctx.role === "salesperson") {
    return (
      <div>
        <h1 className="text-3xl font-bold">Follow-up cadence</h1>
        <p className="card mt-6 p-10 text-center text-muted">Only owners and managers can change the follow-up cadence.</p>
      </div>
    );
  }
  const [settings, email] = await Promise.all([getCadenceSettings(ctx), getEmailSettings(ctx)]);
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold">Follow-up cadence</h1>
        <p className="mt-1 text-sm text-muted">
          The reminders Grove creates for every new lead until they reply. Day 1 is the day the lead is added. Changes apply from each lead&apos;s next follow-up; reminders already on someone&apos;s list stay put.
        </p>
      </div>
      {email.available && (
        <section className="card space-y-2 p-5" aria-label="Automatic email">
          <AutoEmailSwitch on={email.autoEmail} />
          <p className="text-sm text-muted">
            {email.mine ? `Your emails send from ${email.mine.email}.` : "Connect your Google account so your emails can send."}{" "}
            <Link href="/email" className="font-semibold text-fg underline">Email sending settings</Link>
          </p>
        </section>
      )}
      <CadenceEditor initial={settings.steps} />
      {(settings.checkins.length > 0 || settings.resurface.length > 0) && <StageTimingEditor checkins={settings.checkins} resurface={settings.resurface} />}
    </div>
  );
}
