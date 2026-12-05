import "server-only";

// Google sign-in for sending mail as the person (gmail.send only, Grove cannot read the inbox).
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel. Redirect URI: <site>/api/google/callback
export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.send"];

export function googleEnabled() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GROVE_TOKEN_KEY);
}

export function siteOrigin() {
  return process.env.BETTER_AUTH_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");
}

const redirectUri = () => `${siteOrigin()}/api/google/callback`;

export function googleAuthUrl(state: string, loginHint?: string) {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    // Always show the account chooser so a personal Gmail is not picked by mistake.
    prompt: "select_account consent",
    include_granted_scopes: "true",
    state,
  });
  if (loginHint) p.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "", ...body }),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, string>;
  if (!res.ok) throw new GoogleError(json.error ?? `HTTP ${res.status}`, json.error_description);
  return json;
}

export class GoogleError extends Error {
  constructor(public code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
  /** The person revoked access or the token expired for good. They need to connect again. */
  get needsReconnect() {
    return this.code === "invalid_grant" || this.code === "unauthorized_client";
  }
}

/** Swaps the sign-in code for a refresh token and the account's email address. */
export async function exchangeCode(code: string) {
  const t = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri() });
  if (!t.refresh_token) throw new GoogleError("no_refresh_token", "Google did not return offline access. Try connecting again.");
  if (!(t.scope ?? "").includes("gmail.send")) throw new GoogleError("missing_scope", "Allow Grove to send email when Google asks.");
  // The id_token comes straight from Google's token endpoint over TLS, so reading its payload is safe.
  const payload = JSON.parse(Buffer.from((t.id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8") || "{}") as { email?: string };
  if (!payload.email) throw new GoogleError("no_email");
  return { refreshToken: t.refresh_token, email: payload.email.toLowerCase() };
}

export async function accessToken(refreshToken: string) {
  const t = await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" });
  return t.access_token!;
}

export async function revokeToken(token: string) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => undefined);
}

const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`);
const clean = (v: string) => v.replace(/[\r\n]+/g, " ").trim();

/** Sends a plain text email from the connected account. Returns Gmail's message id. */
export async function sendGmail(token: string, msg: { fromName: string; fromEmail: string; to: string; subject: string; text: string }) {
  const mime = [
    `From: ${encodeHeader(clean(msg.fromName))} <${clean(msg.fromEmail)}>`,
    `To: <${clean(msg.to)}>`,
    `Subject: ${encodeHeader(clean(msg.subject))}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(msg.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64"),
  ].join("\r\n");
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime, "utf8").toString("base64url") }),
  });
  const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; status?: string } };
  if (!res.ok) throw new GoogleError(json.error?.status ?? `HTTP ${res.status}`, json.error?.message);
  return json.id ?? "";
}
