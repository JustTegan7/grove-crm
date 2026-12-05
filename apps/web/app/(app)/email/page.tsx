import type { Metadata } from "next";
import Link from "next/link";
import { getCtx } from "../../../lib/services/ctx";
import { autoEmailQueueSize, getEmailSettings } from "../../../lib/services/autoEmail";
import { AutoEmailSwitch, CheckRepliesButton, DisconnectGoogle, FooterEditor } from "../../../components/app/AutoEmail";

export const metadata: Metadata = { title: "Email sending" };

const NOTICE: Record<string, { tone: "ok" | "error"; text: string }> = {
  connected: { tone: "ok", text: "Google connected. Your email follow-ups can now send from your address." },
  cancelled: { tone: "error", text: "Google was not connected." },
  expired: { tone: "error", text: "That sign-in took too long. Try again." },
  scope: { tone: "error", text: "Grove needs permission to send email. Connect again and leave that box checked." },
  failed: { tone: "error", text: "Google could not be connected. Try again." },
};

export default async function EmailPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const ctx = await getCtx();
  const [s, sp] = await Promise.all([getEmailSettings(ctx), searchParams]);
  const queued = s.autoEmail ? await autoEmailQueueSize(ctx) : 0;
  const notice = sp.google ? NOTICE[sp.google] : undefined;

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Email sending</h1>
        <p className="mt-1 text-sm text-muted">
          When automatic email is on, Grove sends each lead&apos;s email follow-up steps from the business owner&apos;s Google account every morning, using your <Link href="/templates" className="underline">message templates</Link>. Calls and texts stay on Today.
        </p>
      </div>

      {notice && <p className={`card p-3 text-sm ${notice.tone === "error" ? "text-[var(--overdue)]" : ""}`} role="status">{notice.text}</p>}

      {!s.available ? (
        <p className="card p-6 text-sm text-muted">Google sending is not set up on the server yet. An owner needs to add the Google keys in Vercel.</p>
      ) : (
        <>
          <section className="card space-y-3 p-5" aria-labelledby="h-mine">
            <h2 id="h-mine" className="font-bold">Your Google account</h2>
            {s.mine ? (
              <>
                <p className="text-sm">Sending as <span className="font-semibold">{s.mine.email}</span>. Emails show in your Gmail Sent folder and replies come to your inbox.</p>
                {s.mine.canRead ? (
                  <p className="text-sm text-muted">Grove checks this inbox for emails from your businesses about every 10 minutes while you use it, and each morning. A reply stops that lead&apos;s follow-ups and shows on its page.</p>
                ) : (
                  <p className="text-sm text-[var(--overdue)]">Reconnect Google to turn on reply detection. Grove now reads emails from your businesses so it can stop follow-ups when they reply.</p>
                )}
                {s.mine.lastError && <p className="text-sm text-[var(--overdue)]">{s.mine.lastError}</p>}
                <div className="flex flex-wrap gap-2">
                  {(s.mine.lastError || !s.mine.canRead) && <a href="/api/google/connect" className="btn btn-primary btn-sm">Reconnect Google</a>}
                  {s.mine.canRead && !s.mine.lastError && <CheckRepliesButton />}
                  <DisconnectGoogle />
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-muted">Connect the Google account you send business email from. Grove sends your follow-ups and only looks at emails from your businesses to spot replies.</p>
                <a href="/api/google/connect" className="btn btn-primary btn-sm w-fit">Connect Google</a>
              </>
            )}
          </section>

          {s.canToggle && (
            <section className="card space-y-4 p-5" aria-labelledby="h-team">
              <h2 id="h-team" className="font-bold">Automatic email for the team</h2>
              <FooterEditor draft={s.footerDraft} saved={Boolean(s.footer)} preview={{ company: ctx.workspace.name }} />
              <hr className="border-line" />
              <AutoEmailSwitch on={s.autoEmail} />
              {s.autoEmail && <p className="text-sm text-muted">{queued} email {queued === 1 ? "step is" : "steps are"} due and will send at the next morning run if the owner is connected.</p>}
              <ul className="divide-y divide-line text-sm">
                {s.team.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="font-semibold">{m.name}</span>
                    {m.connected ? (
                      <span className={m.connected.lastError ? "text-[var(--overdue)]" : "text-muted"}>{m.connected.lastError ? "Needs to reconnect" : m.connected.email}</span>
                    ) : (
                      <span className="text-muted">Not connected, their email steps stay as tasks</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <section className="text-sm text-muted" aria-labelledby="h-how">
        <h2 id="h-how" className="mb-2 font-bold text-fg">How it works</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Runs once each morning. It sends email steps due today, or up to 2 days late, so turning it on never sends a backlog.</li>
          <li>Each sent email is logged on the business and the next step is scheduled, just like pressing Done.</li>
          <li>When a business emails you back, Grove stops its follow-ups, moves it to the reply stage and shows the email on its page and on Today. Grove only looks at emails sent from your businesses&apos; addresses.</li>
          <li>Any business can be switched to manual on its page. Steps with no email template, no address, or no connected owner stay as tasks.</li>
          <li>Up to 100 automatic emails per person per day.</li>
        </ul>
      </section>
    </div>
  );
}
