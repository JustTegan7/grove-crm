import { api, json } from "../../../../../../lib/api/handler";
import { completeTask } from "../../../../../../lib/services/tasks";

// Body is optional. Workflow steps that need a link take { "url": "https://..." }; older apps send no body.
export const POST = api(async (ctx, req, p) => completeTask(ctx, { url: (await json(req)).url, id: p.id }));
