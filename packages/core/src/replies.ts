// Matching lead replies in Gmail. Pure.


/** "Sam Lee <Sam@Shop.com>" -> "sam@shop.com". Null when there is no address. */
export function emailAddressOf(from: string | null | undefined): string | null {
  if (!from) return null;
  const m = from.match(/<([^>]+)>/) ?? from.match(/([^\s<>"]+@[^\s<>"]+)/);
  const a = m?.[1]?.trim().toLowerCase();
  return a && a.includes("@") ? a : null;
}

/** Gmail search for mail from any of these addresses since a moment, leaving out what we sent. */
export function replySearchQuery(addresses: string[], since: Date): string {
  const list = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter((a) => /^[^\s"()]+@[^\s"()]+$/.test(a)))];
  return `from:(${list.join(" OR ")}) after:${Math.floor(since.getTime() / 1000)} -in:sent -in:drafts -in:chats`;
}

/** Drops the quoted earlier message under a reply ("On Mon, ... wrote:" and "> " lines). */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const joined = `${line} ${lines[i + 1] ?? ""}`;
    if (/^On .+wrote:\s*$/.test(line.trim()) || /^On .+ wrote:\s*$/.test(joined.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim()) || /^From: .+/.test(line.trim()) && out.length > 0) break;
    if (line.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Title of the task created when a business emails us, so it can be found and not duplicated. */
export const REPLY_TASK_PREFIX = "Reply to ";
export function replyTaskTitle(business: string): string {
  return `${REPLY_TASK_PREFIX}${business.trim()}`.slice(0, 200);
}
