/**
 * Turns what a person typed into a safe, tappable web link. Only http and https are ever returned,
 * so a stray "javascript:" or "file:" value can never become a link.
 */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const BARE_DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;

export function webHref(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v || /\s/.test(v)) return null;
  if (SCHEME.test(v)) return /^https?:\/\/\S+$/i.test(v) ? v : null;
  return BARE_DOMAIN.test(v) ? `https://${v}` : null;
}

/** Pulls every link out of free text such as a socials box ("instagram.com/x, facebook.com/y"). */
export function extractLinks(text: string | null | undefined): { label: string; href: string }[] {
  const seen = new Set<string>();
  const out: { label: string; href: string }[] = [];
  for (const token of (text ?? "").split(/[\s,;]+/)) {
    const clean = token.replace(/^[(<"']+|[)>"'.]+$/g, "");
    const href = webHref(clean);
    if (href && !seen.has(href)) {
      seen.add(href);
      out.push({ label: clean.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, ""), href });
    }
  }
  return out;
}

/** Social and listing sites a business can have. "Other" covers anything else. */
export const SOCIAL_KINDS = ["Facebook", "Instagram", "Yelp", "Google", "TikTok", "YouTube", "X", "LinkedIn", "Nextdoor", "Other"] as const;
export type SocialKind = (typeof SOCIAL_KINDS)[number];
export type SocialLink = { kind: SocialKind; url: string };

const KIND_BY_HOST: [RegExp, SocialKind][] = [
  [/(^|\.)(facebook|fb)\.com$/i, "Facebook"],
  [/(^|\.)instagram\.com$/i, "Instagram"],
  [/(^|\.)yelp\.[a-z.]+$/i, "Yelp"],
  [/(^|\.)(google\.[a-z.]+|goo\.gl|g\.page)$/i, "Google"],
  [/(^|\.)tiktok\.com$/i, "TikTok"],
  [/(^|\.)(youtube\.com|youtu\.be)$/i, "YouTube"],
  [/(^|\.)(x\.com|twitter\.com)$/i, "X"],
  [/(^|\.)linkedin\.com$/i, "LinkedIn"],
  [/(^|\.)nextdoor\.com$/i, "Nextdoor"],
];

/** Guesses the site from a link, so old free-text socials still get a label. */
export function guessSocialKind(url: string): SocialKind {
  const href = webHref(url);
  if (!href) return "Other";
  let host = "";
  try {
    host = new URL(href).hostname;
  } catch {
    return "Other";
  }
  return KIND_BY_HOST.find(([re]) => re.test(host))?.[1] ?? "Other";
}

const KIND_LINE = new RegExp(`^(${SOCIAL_KINDS.join("|")})\\s*:\\s*(\\S+)$`, "i");

/**
 * Reads the socials field as a list. New saves store one "Kind: url" per line; older free text
 * ("instagram.com/x, facebook.com/y") still works and each link gets its site guessed.
 */
export function parseSocials(text: string | null | undefined): SocialLink[] {
  const out: SocialLink[] = [];
  const seen = new Set<string>();
  for (const line of (text ?? "").split(/\r?\n/)) {
    const m = line.trim().match(KIND_LINE);
    if (m) {
      const kind = SOCIAL_KINDS.find((k) => k.toLowerCase() === m[1].toLowerCase())!;
      const href = webHref(m[2]);
      if (href && !seen.has(href)) {
        seen.add(href);
        out.push({ kind, url: m[2] });
      }
      continue;
    }
    for (const l of extractLinks(line)) {
      if (seen.has(l.href)) continue;
      seen.add(l.href);
      out.push({ kind: guessSocialKind(l.href), url: l.label });
    }
  }
  return out;
}

/** Writes the list back as one "Kind: url" per line. Blank or unsafe links are dropped. */
export function formatSocials(links: { kind: string; url: string }[]): string {
  return links
    .map((l) => ({ kind: SOCIAL_KINDS.find((k) => k === l.kind) ?? "Other", url: l.url.trim() }))
    .filter((l) => webHref(l.url))
    .map((l) => `${l.kind}: ${l.url}`)
    .join("\n");
}

/** Tappable links for the socials field, labelled by site ("Facebook", "Yelp"). */
export function socialLinks(text: string | null | undefined): { label: string; href: string }[] {
  return parseSocials(text).map((l) => ({ label: l.kind === "Other" ? l.url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "") : l.kind, href: webHref(l.url)! }));
}
