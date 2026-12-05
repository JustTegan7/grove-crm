import type { Metadata } from "next";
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
  const settings = await getCadenceSettings(ctx);
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold">Follow-up cadence</h1>
        <p className="mt-1 text-sm text-muted">
          The reminders Grove creates for every new lead until they reply. Day 1 is the day the lead is added. Changes apply from each lead&apos;s next follow-up; reminders already on someone&apos;s list stay put.
        </p>
      </div>
      <CadenceEditor initial={settings.steps} />
      {(settings.checkins.length > 0 || settings.resurface.length > 0) && <StageTimingEditor checkins={settings.checkins} resurface={settings.resurface} />}
    </div>
  );
}
