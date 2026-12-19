import type { Metadata } from "next";
import { getCtx } from "../../../lib/services/ctx";
import { getWorkflowEditor } from "../../../lib/services/workflows";
import { loadMembers } from "../../../lib/services/workspace";
import { CreateWorkflow, WorkflowSettings } from "../../../components/app/WorkflowSettings";

export const metadata: Metadata = { title: "Fulfillment workflow" };

export default async function WorkflowPage() {
  const ctx = await getCtx();
  const intro = (
    <div>
      <h1 className="text-3xl font-bold">Fulfillment workflow</h1>
      <p className="mt-1 text-sm text-muted">
        The steps from demo to launch. Request demo on a business starts it; moving a business to a client stage starts onboarding. Each step becomes a task when the steps before it are done. Steps given to the business owner move when the owner changes; steps given to a person stay with that person. Steps can be limited to certain packages or add-ons.
      </p>
    </div>
  );
  if (ctx.role === "salesperson") return <div>{intro}<p className="card mt-6 p-10 text-center text-muted">Only owners and managers can change the workflow.</p></div>;
  const [editor, members] = await Promise.all([getWorkflowEditor(ctx), loadMembers(ctx.workspace.id)]);
  if (!editor.workflow) {
    return (
      <div className="space-y-6">
        {intro}
        <div className="card space-y-3 p-10 text-center">
          <p className="text-muted">This workspace has no workflow yet. Start one and add the steps your team follows for each customer.</p>
          <CreateWorkflow />
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {intro}
      <p className="text-sm text-muted">Changes apply to workflows started after you save. Ones already running keep their steps, and any open task can be handed to someone else on the business page.</p>
      <WorkflowSettings name={editor.workflow.name} def={editor.workflow.def} members={members.map((m) => ({ id: m.id, name: m.name }))} canAddStarter={editor.canAddStarter} />
    </div>
  );
}
