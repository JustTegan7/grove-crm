import type { Metadata } from "next";
import { getCtx, canSeeAll } from "../../../lib/services/ctx";
import { mapData } from "../../../lib/services/map";
import { loadMembers, loadStages } from "../../../lib/services/workspace";
import { LeadMap } from "../../../components/app/LeadMap";

export const metadata: Metadata = { title: "Map" };

export default async function MapPage() {
  const ctx = await getCtx();
  const [data, stages, members] = await Promise.all([mapData(ctx), loadStages(ctx.workspace.id), loadMembers(ctx.workspace.id)]);
  return (
    <LeadMap
      data={data}
      stages={stages.map((s) => ({ id: s.id, label: s.label, color: s.color }))}
      members={members.map((m) => ({ id: m.id, name: m.name }))}
      meId={ctx.userId}
      canSeeAll={canSeeAll(ctx)}
    />
  );
}
