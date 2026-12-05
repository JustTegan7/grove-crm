import { runAutoEmails } from "../../../../lib/services/autoEmail";
import { checkReplies } from "../../../../lib/services/replies";

// Called once a day by Vercel Cron (see vercel.json). Vercel sends CRON_SECRET as a bearer token.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Check for replies first, so nobody who just wrote back gets the next automatic email.
  const replies = await checkReplies(new Date(), undefined, true);
  return Response.json({ replies, sent: await runAutoEmails(new Date()) });
}
