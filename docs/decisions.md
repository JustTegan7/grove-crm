# Grove: Decisions

Every architecture decision, with the reason. Claude Code reads this before changing structure. Newest at the bottom of each section.

## Stack (2026-10-06)

- **Next.js 16 + TypeScript + Tailwind v4, Neon Postgres + Drizzle, Better Auth, Vercel Blob, Vercel hosting.** Replaces Supabase. Free tiers cover building and the Evergreen trial; Better Auth runs inside our app so logins are not tied to a database vendor.
- **Start from the Evergreen Digital Website Template.** Reuses the SEO setup (site-config, metadata, JSON-LD, robots, sitemap), security headers, 404, legal pages and CI. Grove is a product, not a client site, so the template's "no database by default" rule does not apply here.

## Built for the iPhone app from day one (2026-10-06)

The iPhone app comes after the web app. These choices cost little now and a lot to retrofit.

1. **Monorepo with npm workspaces.**
   - `apps/web`: the Next.js app (marketing site at `/` plus the signed-in app). The template's `website/` folder moves here.
   - `apps/mobile`: the iPhone app, added later. Empty placeholder for now.
   - `packages/core`: cadence engine, domain types, zod input schemas, date helpers. Plain TypeScript, no Next.js or React imports, so the iPhone app can use the exact same rules.
   - `packages/db`: Drizzle schema, migrations and client.
   - `packages/brand`: color, radius and font tokens as a TypeScript object. Web CSS and the iPhone app both read from it, so the brand stays identical.
   Why: sharing code between web and phone needs separate packages. Moving files into this shape later means touching every import.

2. **iPhone app will be Expo (React Native), not a web wrapper.** Supersedes the earlier Capacitor idea. Reasons: QR scan-to-login needs the camera, follow-ups need push notifications, field sales needs it to work on bad signal, it should feel native, and Apple can reject apps that are only a website in a shell. Better Auth supports Expo, and Expo can use `packages/core` and `packages/brand` directly.

3. **Business logic lives in services, not in server actions.** Every read and write is a plain function in `apps/web/lib/services` that takes `(ctx, input)`, where ctx is the signed-in user, workspace and role, and input is checked with a zod schema from `packages/core`. Server actions are thin wrappers around these. Later, `/api/v1` route handlers wrap the same functions for the iPhone app. Why: server actions only work from the web app. With this split, adding the phone API is wiring, not a rewrite.

4. **IDs are UUIDv7, generated in our code.** Lets the phone create a lead offline and sync it later without ID clashes, and keeps records sortable by creation time.

5. **Every synced table has `updated_at` and `deleted_at`.** Deletes are soft (set `deleted_at`). The phone app syncs "everything changed since my last sync" and needs to learn about deletes too. Data-retention clearing still wipes the personal fields for real; soft delete is for records, not for privacy.

6. **Time zones are stored, not assumed.** Workspaces have a `timezone` (default `America/Los_Angeles`), users can override it. Due dates stay day-level (`YYYY-MM-DD`, no times). "Today" is always worked out in the workspace or user time zone and passed into the cadence engine, never read from the server clock inside it. Why: a laptop, a phone and a Vercel server in another region must agree on what "due today" means.

7. **URLs are stable and shareable** (`/businesses/[id]`, `/today`, `/pipeline`, `/tasks`). The iPhone app will open these same links (universal links on thegrovecms.com), so do not rename routes casually.

8. **Reserved identifiers.** Bundle ID `com.thegrovecms.app`, URL scheme `grove`, app name "Grove". Better Auth `trustedOrigins` will include `grove://` when the app is added.

9. **Files from the phone** will upload straight to Vercel Blob with short-lived upload tokens issued by a guarded route, so large photos never pass through our server.

## Data rules

- Grove never stores financing, credit, SSN or loan data.
- Pipeline stages and cadences are data per workspace, never hardcoded.
- The database table is `contacts`; the UI calls them "Businesses".
- Day-level dates only. No em dashes in UI copy or docs.

## Grove Lite (2026-10-30)

- **One workspace for now (Evergreen Digital).** Our own `workspaces` and `memberships` tables instead of Better Auth's organization plugin, simpler and enough for Lite. Multi-workspace sign-up comes with the dealership pilot.
- **Sign-up is limited to an allowlist** (`GROVE_TEAM` env var, `email:role` pairs) checked on the server in a Better Auth hook, instead of fully disabled sign-up plus a create-user script. Teammates create their own password and land in the workspace with the right role. Adding someone is one env var edit.
- **Migrations run on every Vercel deploy** (`vercel-build` script). No one has to run them by hand against production.
- **Writes use Neon batches** (one transaction per batch over HTTP) so a stage change and its task changes land together.
- **Cadence day numbers**: Day 1 is the day the lead was added, so Day N is due on created date plus N minus 1. A late completion schedules the next step no earlier than today.
- **Leaving New Lead**: completing the Day 1 follow-up moves a lead to the next active stage (Reached Out).
- **Proposal Sent stops the cadence** like Contacted does, since they have clearly talked to us.
- **Decide task targets** are found by behavior: Recycle is the parked stage with resurface days, Do Not Contact is the parked stage that clears tasks.
- Deferred from Lite: undo toasts, command palette, CSV import from Sheets, file uploads (Vercel Blob), dnd-kit (native drag plus a stage menu for now), Playwright suite, auto-sent emails and texts.

## CSV import (2026-11-01)

- **Owners and managers only**, at `/import`. The role check lives in the import service; the nav link is hidden for salespeople.
- **The file is never stored.** It is parsed in memory on the server with papaparse for each step (analyze, dry run, import). Max 2 MB and 5000 rows. Server action body limit raised to 3 MB for this.
- **Pure rules live in `packages/core/src/importer.ts`** (header guesses, value parsing, dedupe, starting tasks) with tests. The service loads data, calls core and writes.
- **Sensitive columns are never read.** Headers that look like financing, credit, SSN, loan, bank or income data default to Skip, cannot be remapped in the UI, and core ignores them even if mapped.
- **Duplicates**: same digits-only phone (7+ digits, US country code dropped) or same lowercased, trimmed business name, checked against existing contacts and earlier rows in the same file. Duplicates are never created twice. Since Dec 2026 they fill in blanks by default (see Import fills in missing info).
- **Created date**: the mapped column if it parses as a day (ISO, M/D/YY(YY), or month names), otherwise today. Future dates clamp to today. Stored as `created_at` at noon UTC so it stays on the same day in US time zones, and as `cadence_started_on`.
- **Starting tasks reuse the engine.** `onCreate` takes an optional `startedOn` (Day 1). For any stage with cadence behavior `start` (not only the default-new stage, so an old "Reached Out" row is treated the same): if the lead is 14 or more days old it gets one decide task due today with the cadence off; otherwise the cadence starts from the created date with the next step no earlier than today. Every other stage gets the engine's normal entry behavior from today (client check-ins, recycle resurface, DNC clears).
- **Stage values** in the CSV auto-match a workspace stage by label or key; anything unmatched uses the chosen default stage unless mapped by hand.
- **Unknown tier values** are kept as a line in notes instead of failing the row. Bad emails, bad launch dates and missing names are row errors.
- **Writes go in Neon batches of 100** (one transaction each). If a later batch fails, earlier batches stay; running the import again skips them as duplicates.
- **One "Imported from CSV" system activity** per business.

## Undo on toasts (2026-11-01)

- **Covered actions**: complete a task, snooze, move stage (board and profile), They replied, Recycle or Do not contact, change owner, delete a business. Creating, editing and logging are not undoable (just edit or delete).
- **How it works**: the service records exactly what it changed (contact fields before, tasks it created, tasks it cancelled, the task it completed or snoozed, task owners, activities it wrote) and returns it as a token signed with HMAC using `BETTER_AUTH_SECRET`. The browser only holds the token. `applyUndo` checks the signature, that it is the same person and workspace, and a 2 minute window, then reverses those exact rows in one Neon batch. Activities and created tasks are soft deleted.
- **Safety check**: engine writes now set the contact's `updated_at` explicitly. Undo refuses ("This business changed since") if the contact was changed again after the action, so an undo never stomps on newer work.
- **Created task and activity IDs** are generated in `applyEffects` (UUIDv7) so the undo knows them without a read back.
- The toast shows Undo for 6 seconds; the token itself is valid for 2 minutes.

## Command palette (2026-11-01)

- **Opens with Ctrl or Cmd K anywhere, or "/" when not typing.** Also a "Search or jump" button in the top bar so it works on touch screens.
- **Actions**: Add a lead, Set a reminder, Go to Today, Pipeline, Businesses, Tasks, Switch theme, and Import from CSV for owners and managers.
- **Businesses** search by name, niche and contact using a small fuzzy matcher in `@grove/core` (`search.ts`, tested): prefix, then word start, then initials ("mca" for Mill Creek Auto), then substring, then letters in order. No library. It searches the list the app layout already loads (up to 500), so no extra request per keystroke.
- **Accessible as an ARIA combobox**: focus stays in the input, results are a listbox announced with `aria-activedescendant`, arrows, Home, End, Enter and Esc all work.

## Files on a business (2026-11-01)

- **Private Vercel Blob store.** Files are uploaded with `access: "private"` under `ws/<workspace>/contacts/<business>/<file id>-<safe name>`. The browser never gets a Blob URL. Every view and download goes through `/api/files/[id]`, which checks the signed-in member's workspace and that the business is not deleted.
- **Server upload, 4 MB max for now**, because Vercel caps a request at 4.5 MB. Server action body limit is 4.5 MB. The phone app will use direct client uploads with short-lived tokens (decision 9 above) for bigger photos.
- **Allowed types**: JPG, PNG, WebP, GIF, HEIC, PDF, TXT, CSV, Word, Excel and PowerPoint (`@grove/core` files.ts). Everything else is refused, so nothing a browser could run as a page is ever served.
- **Removing a file deletes the bytes for real** and soft deletes the row, with an activity line. It is not undoable on purpose.
- New table `contact_files` (migration 0001), applied automatically on the next Vercel deploy.

## Lite fine-tuning (2026-11-01)

- **Edit tasks**: any open task (not decide tasks) can move to a specific day (today or later) and get a note. Only reminders people set themselves can be renamed or deleted; follow-ups, check-ins and resurface tasks come from the cadence, so they are snoozed or moved, not deleted. Edits and deletes are undoable.
- **Duplicate warning on New lead**: before saving, Grove checks for the same name (lowercased, trimmed, spaces collapsed) or the same phone (last 10 digits). If found, it lists them with links and the button becomes "Add anyway". It warns, never blocks.
- **Team page** (`/team`, owners and managers): members, and the homepage waitlist signups (newest first, mailto links).
- **Password reset**: Better Auth reset flow with a one hour, single use link, signing the person out everywhere after a reset. Emails go through Resend's HTTP API when `RESEND_API_KEY` and `EMAIL_FROM` are set; until then the request quietly does nothing and the page says to ask an owner. The forgot form gives the same answer for any email so accounts cannot be probed.
- **Owner fallback**: owners can set a temporary password for a teammate on the Team page (hashed with Better Auth's own hasher, signs them out everywhere). Works without email.

## Workspaces, invites and message templates (2026-11-14)

- **Industry templates in `@grove/core`**: agency (Evergreen), small business, dealership, door to door. Big business starts from small business. A workspace copies its template's stages and cadence on creation, then owns them as data. The engine still never reads stage names.
- **Dealership stages**: New Lead, Attempting Contact, Contacted, Appointment Set, Showed, Sold (60 day check-ins), Recycle Bin (90 day resurface), Do Not Contact. Same Day 1/3/5/10/14 email, call, text cadence. This is a first draft to adjust after the pilot.
- **Open sign-up is off by default.** Setting `GROVE_OPEN_SIGNUP=true` on Vercel lets anyone create a login and then a workspace at `/start`. Until then, sign-up still needs the Evergreen team list or an invite.
- **Invites**: an owner invites a manager or salesperson by email on the Team page. When that email signs up (or is already signed in with no workspace), they join with that role. Already-existing logins cannot be invited, so nobody is moved between workspaces by accident.
- **Message templates** are per workspace (`message_templates`): channel, optional cadence day, subject (email only) and body, with merge fields `{{business}} {{contact}} {{first_name}} {{owner}} {{company}}`. Pure fill-in rules live in `@grove/core` (`messages.ts`) with tests. Missing values fall back to plain words ("there", "your business") and unknown fields are rejected on save. New workspaces get five starter templates. Owners and managers edit them at `/templates`.
- **Deferred**: AI-written messages (templates first), a "Copy message" button on tasks, role-based visibility (`canSeeAll`), billing.

## Retention and Copy message (2026-11-14)

- **Retention rule**: a business parked (Recycle Bin or Do Not Contact, found by stage group) for 28 days loses its person details: contact name, role, phone, email and social. Business name, website, stage, notes and history stay, so a Do Not Contact business is still recognised if it is added again. A "Contact details cleared" activity is written. Rules live in `@grove/core` (`retention.ts`) with tests.
- **No separate 4 week clock for socials.** They clear with the other person details, not on their own timer, so socials stay useful while a lead is active.
- **The job is off until `GROVE_RETENTION=on`.** Until then the daily cron only reports what it would clear. Turn it on after checking the Recycle Bin: Recycle Bin businesses resurface as a task after 90 days, but their phone and email are gone after 28, so a resurfaced lead needs its details found again. If that is not wanted, limit clearing to Do Not Contact stages.
- **Cron**: `apps/web/vercel.json` calls `/api/cron/retention` daily at 11:00 UTC. The route needs `CRON_SECRET` set on Vercel (Vercel sends it as a bearer token) and is otherwise 401.
- **Copy message**: follow-up tasks on Today and Tasks show a Copy message or Copy script button. The template is picked by cadence day and channel (exact day first, then any day for that channel), and filled in with the business, contact first name, the signed-in person and the workspace name. Nothing is sent by Grove.

## Phone API and QR login (2026-11-14, v2)

- **Release names**: v1 is the web app, v2 is the iPhone app, v3 is the dealership version.
- **`/api/v1`** wraps the same services as the web actions, so permissions and workspace scoping are identical. Routes: `me`, `tasks` (+ complete, snooze, decide), `businesses` (+ stage, replied, activities), `undo`, `qr/approve`. Errors come back as `{ error }` JSON with 400, 401, 403 or 404. The proxy lets `/api/v1` through because it answers 401 itself instead of redirecting to the login page.
- **Phone sign-in** uses Better Auth's bearer plugin: sign in with email and password, keep the token from the `set-auth-token` header in the phone's secure storage, send it as `Authorization: Bearer`. No cookies and no Expo auth plugin needed.
- **QR login to the web**: the login page shows a QR holding a random code (`grove://qr/<code>`) and keeps a separate poll secret in memory. The signed-in phone approves the code. The browser, holding the secret, collects a Better Auth one-time token once and exchanges it for a normal session cookie. Codes live 2 minutes, only hashes are stored, rows are single use, and the token is wiped when collected. The web browser shares the phone's session, so signing out everywhere ends both.
- **Message templates reach the phone already filled in** (tasks carry `message`), so the phone never needs the merge rules.

## iPhone app v2 (2026-11-14)

- **`apps/mobile` is Expo SDK 58 with Expo Router, outside the root npm workspaces.** React Native and Next.js need different React and tooling trees, so it installs on its own (`cd apps/mobile && npm install`). It imports only dependency-free files from `packages/core` (dates, types) and `packages/brand` through `lib/shared.ts`, with Metro watching `../../packages`.
- **Screens in v2**: login, Today, Pipeline, Businesses with search, business profile, new lead, Scan to log in. Task actions match the web (complete, tomorrow, they replied, recycle or do not contact, copy message, call and text).
- **Not in v2 yet**: push reminders, offline capture and sync, direct photo upload. Add after the first App Store build is approved.
- **Builds use EAS cloud builds** (`eas.json`), so no Mac is needed. Submission needs a paid Apple Developer account.
- **Placeholder art**: the app icon is the brand mark on teal rendered from `packages/brand`. Replace with final artwork before submission if you want something different.

## Not decided yet

- Offline sync engine for the phone (build simple "changes since" sync first, pick a library only if needed).
- Push provider details (Expo push service is the default plan).
- Dealership stage template.

## Phone polish (v2)
- Phone numbers are validated on create and update only: 7 to 15 digits, optional leading + and country code, optional extension. The CSV importer stays lenient so old sheets still import. Numbers are stored as typed; `dialable()` in core strips formatting for tel and sms links.
- Call, Text and Email on a task open the native app with the message prefilled. Nothing tracks automatically. After the app opens, returning to Grove on Today asks "Finished?" with Mark done or Not yet.
- Session refresh is silent once signed in, so the tab navigator is no longer rebuilt after an action.
- Message templates on mobile: each business profile lists templates filled in for that business, with Copy and Open in Messages or Mail. More shows a pointer. Editing stays on the web.

## Visibility (v2.1)
- Owners and managers always see every business and task. Salespeople see everything when the workspace is "team" and only their own when it is "own". Owners set this on the Team page. Every new workspace starts as "own" (decided by Tegan). Existing workspaces such as Evergreen stay "team" until an owner changes it.
- Enforced in services (contacts, tasks, files, duplicate check), not in pages. A hidden business behaves as not found. A duplicate match that belongs to someone else is shown as "A teammate's business" with no link, so a rep still learns the lead is taken.
- The phone app reads `canSeeAll` from /me and hides the Whole team toggle when false.

## Pricing and billing (v2.1)
- Plans: Solo $12 flat, Team $10 per user (minimum 2), Dealership $299 per rooftop with 10 users and $15 per extra user. 14-day trial with a card, yearly costs 10 months. Chosen from competitor research to sell easily, set in `packages/core/src/plans.ts`. Full detail and sources in docs/pricing.md.
- Grove is included only in the Growth (3 users) and Elite (5 users) website packages, decided by Tegan. Ultra-Lite and Basic clients buy it standalone. It is also sold on its own to people with no website. Included workspaces use plan "included" and are never billed by Stripe.
- Stripe Checkout builds its prices inline from plans.ts, so no products or price ids exist in the dashboard. A webhook copies subscription state onto the `subscriptions` row, which is what Grove checks.
- Billing stays off until `GROVE_BILLING=on`. Migration 0006 marks every existing workspace comped, so enabling billing never locks out Evergreen.
- Seats: invites are blocked when a plan has no room (Solo, or an included package at its limit). Team and Dealership quantities sync to Stripe when people join or leave. Deleting the last member cancels the Stripe subscription.
- The iPhone app has no purchase UI, so it stays outside Apple's in-app purchase rules. A blocked workspace gets a 402 from /api/v1.

## Field kit extras (v2.1)
- Photos: Take photo or Choose photo on a business uploads to the existing private file store through POST /api/v1/businesses/[id]/files. Quality is 0.5 so a phone photo stays under the 4 MB limit.
- Offline capture: only new leads are queued on the phone, and only when the request never left the phone (no signal). A timeout is not queued, because the server may have saved it and a retry would duplicate it. Queued leads send on app open, on coming back to the app, and when the connection returns, and Today shows how many are waiting.
- Reminders: a phone registers an Expo push token after the person taps Turn on reminders. A daily cron at 16:00 UTC (8 or 9 in the morning Pacific) sends one push to people with tasks due or overdue, counted in each person's own time zone. Remote push does not work in Expo Go on every platform, so test it in the EAS build.

## Security hardening (Nov 2026)
- Auth rate limits moved to database storage with tight rules on sign-in, sign-up and reset. Memory storage does not work across serverless instances. A rate_limit table backs this and the QR login limits.
- Internal error text (SQL, connection details) is filtered out before it reaches the phone API or server actions.
- Next.js pinned to 16.4.6 for the critical advisories. Full list and the owner checklist are in docs/security.md.

## Store readiness
- **Both stores from one app.** Same Expo app ships to iPhone and Android. Android builds an app bundle (`eas.json` production, `buildType: app-bundle`) with an adaptive icon (circles on brand teal).
- **Icon is opaque.** Apple rejects icons with transparency, so `icon.png` is flattened onto the brand teal.
- **Splash** uses `expo-splash-screen` with the brand teal and the logo, set through the config plugin.
- **Public pages for the stores**: /privacy (real policy, replaces the early-access placeholder), /support and /delete-account (Google Play requires a web deletion URL). All three are public in `proxy.ts` and in the sitemap.
- **Support email** lives in `siteConfig.supportEmail` so it is changed in one place.
- **Migration 0006 seed sets its own id.** The first version of the comped-subscriptions seed left out `id`, which has no database default (IDs are made in app code), so it failed on any database that already had workspaces and the Vercel build stopped at the migrate step. The seed now uses `gen_random_uuid()` for those rows only. Migration 0006 was never applied anywhere, so editing it in place is safe.
- **Migrations 0005 to 0008 are safe to re-run.** A deploy applied 0005 to the live database without recording it, so every later deploy failed with "column visibility already exists". These migrations now use `IF NOT EXISTS` and duplicate-safe constraint blocks, and were tested against a fresh database, a fully applied one and one with only 0005 applied. Rule going forward: a migration that touches a live database should be re-runnable, because a failed build can leave it half applied.

## Mantine UI and import upgrade (Dec 2026)
- **Mantine 9 is the component library.** Added app-wide through `components/Providers.tsx`. New and reworked screens use Mantine components; older screens keep the Tailwind `.btn`, `.card` and `.input` classes and move over as they are touched, so nothing breaks at once.
- **CSS layer order** in globals.css is `theme, base, mantine, components, utilities`. Mantine's layered styles sit above Tailwind's reset (so Mantine buttons and inputs keep their styles) and below Grove components and Tailwind utilities (so a class always wins over a Mantine default).
- **One theme, two systems.** `lib/mantine-theme.ts` maps Mantine to the Grove tokens: the "grove" palette runs lime to teal so the primary is teal in light and lime in dark, the "dark" palette is the Grove dark surfaces, and surface and text variables point at `--surface`, `--fg`, `--muted` and `--border`. Light or dark is saved under the same `grove-theme` key for both, through `useToggleTheme()`.
- **Import fields added:** Assigned to (matched to teammates by email, full name or a unique first name, with a review step to fix matches), Last contacted (sets last activity), Next follow-up (adds one reminder, past dates land on today, none for stages that clear tasks), Check-in frequency (words like monthly or a number of days). Notes can take several columns and labels each one. Values Grove cannot read are added to the notes instead of being dropped.
- **Import screen** is a three-step Mantine stepper: drag-and-drop upload with a downloadable template, column matching with example values and a hint for every field plus a list of fields not matched yet, then a dry run with stage and teammate matching.
- **Navigation:** Import, Message templates and Team now sit in a labeled Workspace section in the sidebar and in the account menu (the only route on phones). Businesses has an Import button and the empty state points to import.

## Lead map (Dec 2026)
- **Address on every business.** One `address` text field, editable on the business page and filled by the import. The import's Address field takes several columns (Street, City, State, Zip) and joins them with commas. An older phone app that leaves `address` out of an update keeps the saved one.
- **Coordinates are tied to the address they came from.** `lat`, `lng` and `geocoded_address` sit on contacts. A pin is shown only while `geocoded_address` equals `address`, so editing an address hides the old pin until it is looked up again, with no extra bookkeeping. Equal with no `lat` means it was not found.
- **Geocoding is free and lazy.** Nothing is looked up during import or save. Opening the Map looks up pending addresses 12 at a time until done, so a big import never slows down. US Census geocoder first (free, no key, best for street addresses), then OpenStreetMap Nominatim for misses, paced at one a second per its policy. Suite and unit numbers are dropped before the lookup. A lookup that errors is retried next time, not marked not found.
- **Map tiles are OpenStreetMap's** with attribution, drawn with Leaflet (no key, no cost). Before selling Grove widely, move tiles and the Nominatim fallback to a paid provider (MapTiler, Stadia or similar), since OpenStreetMap's free servers are not meant for heavy commercial traffic.
- **Map page** (`/map`, a fifth tab on phones): pins colored by stage, stage filter chips with counts, an assigned-to filter, Near me (blue dot plus a closest-first list), and a business card with Directions (Google Maps), Call, Log visit (adds a note "Stopped by in person") and a stage changer. Visibility rules apply: a salesperson on an "own" workspace sees only their pins.
- **Location permission:** the Permissions-Policy header now allows geolocation for Grove itself (`geolocation=(self)`) so Near me works. Still blocked for any embedded third party.
- **Opens where you are.** The Map asks for location on open and follows you (watchPosition) so distances stay current while walking. The first fix centers on you at street level. Without location it reopens at the last view (saved per browser), then falls back to fitting all pins.
- **Narrowing down:** search by name, contact or address; distance filter (1, 5, 10 mi, Any) once location is known; the list shows only what is on screen ("In this area") or everything.
- **Move pin.** When the lookup lands a pin on the wrong spot, Move pin then a tap on the map (or Pin to my spot at the door) saves it by hand. It is stored against the current address, so the geocoder leaves it alone until the address is edited.

## Smart lead filters (Dec 2026)
- **Filters live in the URL.** `missing`, `match`, `due`, `pin`, `owner`, `tier`, `stage`, `sort` and `q` on `/businesses`, parsed and rebuilt by `parseLeadFilters` and `leadFiltersQuery` in `@grove/core`. Any filtered view can be bookmarked or shared with a teammate. Unknown values are dropped.
- **Missing info chips with counts:** No address, No phone, No email, No contact name, No website (neither website nor live site URL), No socials, No way to reach (no phone, email or socials), plus Not found on map (address saved but the lookup failed). Blank or whitespace counts as missing. Two or more chips match all by default, with a Missing any toggle.
- **Follow-up chips:** Overdue, Due today, Due this week (today plus 6 days), No follow-up set. Based on the earliest open task.
- **Gaps on every row.** Each business shows a small "No address, phone" pill under its name so gaps are visible without filtering. Search also covers email and address now. New sort: Newest first.
- Counts come from one aggregate query (`countGaps`) and respect visibility rules, so a salesperson only counts their own businesses.

## Editable follow-up cadence (Dec 2026)
- **Owners and managers edit the cadence** at `/cadence` (Workspace section and command palette). Salespeople see a note instead, and the service checks the role too.
- **Steps are a list of day plus channel**, 1 to 20 steps, days 1 to 365, no repeat of the same day and channel. Saved in day order, with call, text, email on the same day. A visual timeline shows the spacing.
- **Saving keeps matching steps.** A step with the same day and channel keeps its id; removed steps are soft deleted; new ones are inserted (`planCadence` in `@grove/core`).
- **Leads part way through are not reset.** Reminders already scheduled stay. When one is completed, the next step is the one after it in the new order, or, if its step was removed, the first step on a later day. A step added earlier than where a lead already is gets skipped for that lead.
- **Check-ins and recycling timing** are on the same page: days between client check-ins and days before a recycled lead comes back, only for stages that already use them (turning these on for a stage stays a setup choice). A business's own check-in frequency still wins.

## Automatic email follow-ups (Dec 2026)
- **Sent from each person's own Google account** with the `gmail.send` scope only (Grove cannot read mail). Connect at `/email` (account menu, Email sending). Emails show in their Gmail Sent folder and replies go to their inbox. The refresh token is AES-256-GCM encrypted with `GROVE_TOKEN_KEY` in `google_connections`, one per user.
- **Two switches.** `workspaces.auto_email` (owners and managers, on the Cadence and Email sending pages, off by default) and `contacts.auto_email` (on by default, switch on each business page) so a lead can be handled by hand.
- **Daily cron** `/api/cron/auto-email` at 17:00 UTC (9 AM Pacific). Sends email follow-up steps due today or up to 2 days late from the business owner's account, using the same template pick as Today (exact day, then any-day email template). Older overdue steps stay manual so switching on never sends a backlog. Cap of 100 per person per run.
- **Never twice.** The job claims a task by setting `tasks.auto_sent_at` before sending. On success the task is completed through `onComplete`, so the next step is scheduled exactly as if Done was pressed, and an email activity is logged. On failure the task stays on Today and a note is logged; if Google access was revoked the connection is flagged and the person sees Reconnect.
- **Skipped, left as a task:** no email address, no email template, owner not connected, connection needing reconnect, business switched to manual. Calls and texts always stay manual.
- **Replies are not read.** They replied still stops the cadence. Reading replies would need a restricted Gmail scope and Google's security review; revisit with a per-connection service (Nylas type) before selling Grove widely.
- **Setup:** Google Cloud OAuth client (Web), consent screen type Internal while only Evergreen Workspace accounts connect (no Google review needed), Gmail API enabled, redirect URI `https://thegrovecms.com/api/google/callback`. Env vars `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GROVE_TOKEN_KEY` (`openssl rand -base64 32`).

## Email footer (Dec 2026)
- **One footer per workspace** (`workspaces.email_footer`), edited by owners and managers on the Email sending page with a live preview. Merge fields work in it. Added under the body of every email follow-up: automatic sends, the prefilled email on Today and Tasks, and the phone app's templates. Calls and texts get no footer.
- **Required before automatic email can be switched on**, since cold email needs an opt-out and a mailing address (CAN-SPAM). The starting text has an address placeholder that must be replaced before it saves.
- Grove does not read replies, so a STOP reply is handled by moving the business to Do Not Contact by hand.

## Reply detection (Dec 2026)
- **Scope added: `gmail.readonly`.** Fine without Google review because the consent screen is Internal (evergreendigitalco.com only). Selling Grove to other companies needs Google's restricted scope review or a per-connection service (Nylas type) instead. Existing connections show Reconnect until they grant it (`google_connections.can_read`).
- **What is read:** only Gmail searches for `from:` the email addresses of businesses in the person's workspaces, excluding sent and drafts. Matching emails are saved in `inbound_emails` (quoted history stripped, 20,000 character cap) and logged as a reply on the business. Nothing in the inbox is changed.
- **Effect:** if the business is in an active cadence, it runs the same `onReplied` as They replied (stops follow-ups, moves to the reply stage). Otherwise the email is just logged. Clients emailing in never get moved.
- **When:** the daily cron checks every inbox before sending automatic emails, so nobody who just replied gets the next step. Opening Today also checks that person's inbox in the background (`after()`), at most every 10 minutes, claimed with `replies_checked_at` so overlapping loads do not double run. A Check for replies now button is on Email sending. Each check overlaps the last by an hour and first looks back 3 days; Gmail ids are unique per inbox so nothing is saved twice.
- **Where it shows:** a New replies card on Today (unseen, own businesses unless viewing Everyone) and Emails from them on the business page, which marks them seen.
- Free: Gmail API and Google Cloud cost nothing at this volume.

## Google Maps on the Lead Map (Dec 2026)
- **Google Maps when `NEXT_PUBLIC_GOOGLE_MAPS_KEY` is set**, otherwise the OpenStreetMap map as before, so the page never breaks. Both sit behind `components/app/mapEngines.ts` (pins, fit, fly, my location, tap to move pin), so LeadMap does not know which one is drawing.
- **Map, Satellite and Hybrid** views, smooth zoom, the built-in Street View person, and a **Street View** button on a selected business that opens the nearest outdoor panorama facing the address.
- **Pins are Advanced Markers** (needs a Map ID: `NEXT_PUBLIC_GOOGLE_MAP_ID`, falls back to Google's `DEMO_MAP_ID`).
- **Cost:** Dynamic Maps are free up to 10,000 loads a month, far above team use. The browser key is restricted to thegrovecms.com and to the Maps JavaScript API. Google Cloud needs a billing account on file.
- Geocoding stays on the free Census and Nominatim lookups.

## Import fills in missing info (Dec 2026)
- **A duplicate row fills only empty fields** on the business already in Grove: niche, contact name, role, phone, email, website, socials, address, source, live site, plan, launch date, check-in frequency. Nothing already there is overwritten. Owner, stage, cadence and tasks are untouched.
- **Notes are added** under the existing notes unless that exact text is already there.
- **A repeat row in the same file** fills the new row it repeats, so the business is created once with everything.
- On by default, with a switch on the preview step ("Fill in missing info on businesses already in Grove"). The preview shows how many businesses get info and, per duplicate row, what it adds. Each filled business logs "Import filled in: Email, Address".
- Rules are pure in `planImport` (`plan.updates`, `fillBlanks`) with tests; the service writes updates in batches of 100 after creating new ones.
- **If Google refuses the key** (wrong key, billing, site not allowed), `window.gm_authFailure` swaps in the OpenStreetMap map in the same spot instead of crashing the page, and logs which variable to check. Google marker calls are guarded for the same reason.

## Send per business, reply tasks, easier switches (Dec 2026)
- **Send email on every business page** (when the person has Google connected and the business has an email). A window with a template picker (or blank), subject and message, sent from their own Google account. The workspace footer is added under it, an email activity is logged, and any open "Reply to" task for that business is completed.
- **Anyone who emails in gets a task.** When reply detection finds an email from a business, the owner gets one open task "Reply to {business}" due today, whether it is a lead in a cadence, a client or anything else. Leads in a cadence still stop and move to the reply stage as before. Only one open reply task per business; a later email after it is done makes a new one. Emails found before this change are not backfilled.
- **Easier automation switches.** Owners and managers get the team-wide switch on Today as well as the Email sending page. The Businesses list shows an "Automatic emails off" pill on businesses switched to manual, and All on / All off applies the per-business switch to every business in the current filtered list (up to 500, with a confirm).

## Inbound demo requests from the website (Dec 2026)
- **`POST /api/inbound/leads`, server to server only.** The Evergreen site's own `/api/lead` calls it; browsers never do. Headers: `X-Grove-Timestamp` (unix seconds), `X-Grove-Signature` (hex HMAC-SHA256 of `timestamp.body` with `GROVE_INBOUND_SECRET`, `sha256=` prefix optional) and `Idempotency-Key`. Requests more than 5 minutes old (or ahead) are rejected, and the signature is compared in constant time. Public in `proxy.ts` because the signature is the gate.
- **Validated by `inboundLeadInput` in `@grove/core`.** Email or phone is required. Phone is lenient on purpose so a paid lead is never lost over formatting.
- **Where it lands:** the workspace in `GROVE_INBOUND_WORKSPACE_ID`. It is required, with no fallback, so a second workspace never catches Evergreen's leads. Stage is `contactedStage()`: the first active stage that stops the cadence, found by stage fields, never by name (the same rule replies use). Saved with automatic emails off, no cadence, and a note with the message and attribution.
- **Unclaimed until someone takes it.** New website leads have `contacts.unclaimed = true` and show in an Unclaimed leads card on Today for every member (and as "Unclaimed" on the Businesses list and business page). The first person to press Claim owns it: the claim is one conditional update (`where unclaimed`), so a second click gets "Someone already claimed this lead." The claimer gets a "Demo request" task due today (call if there is a phone, otherwise email) and open tasks move to them. Setting the owner by hand also clears unclaimed. Unclaimed leads are visible to salespeople even in a private workspace. `owner_id` stays required, so it holds a placeholder (`GROVE_INBOUND_OWNER_EMAIL`, default tegan@evergreendigitalco.com, must be a member) until claimed.
- **Attribution in a new `inbound_leads` table** (one row per request): utm source, medium, campaign, term, content, gclid, gbraid, wbraid, landing page, form placement. Columns rather than only the note so Google Ads offline conversions can be matched later. The note on the business shows the same values for people.
- **Duplicates:** same email or phone (last 10 digits) on a business added, or that asked for a demo, in the last 30 days logs a "Requested a demo again" note on it instead of a new business. If it is already claimed, its owner also gets a task due today unless one is open; if still unclaimed it just stays in the list. Older matches create a new business, as asked.
- **Idempotency:** the key is claimed first (unique per workspace). A repeat returns the first result with `replayed: true`; a repeat while the first is still running gets 409. If handling fails the claim is removed so the site can retry.
- Responses: 201 created, 200 repeat or replay, 400 bad body, 401 bad or stale signature, 409 in progress, 413 too large, 503 not set up.

## Businesses list: filters, area and sorting (Dec 2026)
- **One clean row:** search, sort (submits on change) and a Filters button. The button opens a panel with Stage, Owner, Area and Plan, plus the Follow-up and Missing chips. Active filters show under the row as removable pills with Clear all. Chip clicks keep the panel open (`panel=1`).
- **Area is the city read from the address**, a generated column `contacts.city` (migration 0015): the text before ", WA" (any two-letter state, any case), title-cased. It updates itself whenever the address changes, from any source (app, import, phone app, website leads). To fix a wrong area, fix the address. Addresses without a city and state have no area.
- **Owner filter** is shown to anyone who can see the whole team, with an Unclaimed option. Filtering by a person leaves out unclaimed leads that only hold them as the placeholder owner.
- **Sorts:** Next follow-up (default), Name, Newest, Area A to Z, Owner (unclaimed first, then by name).

## Activity tracking (Dec 2026, Evergreen Operations Upgrade phase 1)
- **One log, extended.** The existing `activities` table is the record of who did what. New columns: `action` (a key from `ACTIVITY_ACTIONS` in `@grove/core` activity.ts), `origin` (`human` or `automated`), `task_id`, `occurred_on`, `on_timeline` and `dedupe_key`. A second events table was ruled out because undo already reverses activity rows by id, so every tracked event is undoable with no new undo code.
- **The business timeline is unchanged.** It now reads only rows with `on_timeline` true. Report-only events (a task created, a task moved to someone) are written with it false. Existing rows default to true. Automated rows show "Automatic" where a name would be.
- **Automated work has no actor.** Services acting on their own (automatic emails, reply detection, website demo requests, retention) run with `ctx.automated`. `activityRow()` in `services/effects.ts` then writes `origin: automated` and `actor_id: null`, so they never count as a teammate's work, even though `ctx.userId` is still the person they act for. Tasks the engine schedules are always automated, even inside a person's action. Replies and demo requests are the other side's doing and never count (`countsAsPersonal`).
- **Task completions belong to whoever pressed Done.** New `tasks.completed_by`. Null for automatic completions. Undo clears it. Old completed tasks keep it null: history is never guessed.
- **Completing is first press wins.** `completeTask` and the decide buttons claim the task with one conditional update (`where done_at is null`) before writing effects, so a double tap, a retry or two devices cannot schedule the next step twice. If the rest of the write fails the claim is released so it can be tried again. This fixes an older race where both presses ran.
- **Dedupe keys** are unique per workspace while the row is live (partial unique index), inserted with `on conflict do nothing`. Used for task completions, launch dates and hand-logged activities with a `clientId`. Undo soft deletes the row, which frees the key.
- **Logging by hand** keeps the old shape (`contactId`, `type`, `body`) so older phone apps work. New optional fields: `action` (call, text, email, visit, meeting, note, demo completed, client onboarded, website launched, other), `occurredOn` (today or up to 30 days back) and `clientId`. With no `contactId` it records work done outside Grove, off the timeline. Log visit on the map now records a visit.
- **Also tracked**: lead added, imported, claimed and assigned (assignment now shows on the timeline and its undo removes the line), pipeline moves, the first launch date set on a business (website launched), emails sent from Grove.
- **Not yet captured automatically**: demo completions and onboarding have no screens yet, so for now they are logged by hand. The fulfillment workflow (phase 3) will record them.
- **Migration 0016 is additive and re-runnable.** `activities.contact_id` becomes nullable; everything else is a new column or index. `packages/db/src/migrations.test.ts` runs every migration against PGlite (in-process Postgres), runs 0016 a second time, and checks dedupe, workspace scoping and the completion claim on real SQL.

## Team performance (Dec 2026, Operations Upgrade phase 2a)
- **`/performance` for everyone, scoped by visibility.** Owners and managers see every member. Salespeople see every member in a shared workspace and only themselves in a private one, the same rule as businesses and tasks (`canSeeAll`). In the private case the queries themselves are limited to their own rows, and team totals are their own numbers. A teammate you cannot see behaves as not found on `/performance/[userId]`.
- **Weeks run Monday to Sunday in the workspace time zone.** An activity counts on its backdated day (`occurred_on`) if it has one, otherwise its `created_at` day in the workspace time zone, worked out in SQL. Task completions count on their `done_at` day the same way. Range rules (`weekOf`, `previousRange`, `resolveRange`) are pure in `@grove/core` performance.ts with tests across Sunday to Monday, month, year and leap year edges.
- **Custom ranges** up to 92 days, from a date form or the URL (`?from=&to=`), so any week or range can be bookmarked, including past ones. Every range is compared with the same number of days just before it.
- **What counts.** Activities are a person's own human events (`countsAsPersonal`), not counting task bookkeeping (task created, reassigned, completed). Tasks completed come from `tasks.completed_by`, so they credit whoever pressed Done. Open and overdue are as of today, since past open counts are not stored. Everyone is listed, including people with nothing recorded.
- **Who did the work** bar (owners, managers, shared workspaces): people, automatic (no actor, or a task the automatic sender completed) and before tracking (rows with no origin, and old completions with no `completed_by` that were not auto sent).
- **Weekly goals** per member and metric in `member_goals` (migration 0017, re-runnable): activities, tasks completed, or one activity type. Owners and managers set them on a person's page. Saving replaces the set (soft delete then insert) under a unique index on live rows. Other ranges scale the weekly target by days and round to at least 1.
- **Navigation:** Performance in the sidebar, in the account menu (the route on phones, since the bottom tabs hold five) and in the command palette.
- **Still to come (2b):** the weekly meeting review with commitments that become tasks, and saved reviews as history.

## Weekly meeting review (Dec 2026, Operations Upgrade phase 2b)
- **`/reviews`, one review per workspace per week** (`meeting_reviews`, unique on live rows by `week_from`, migration 0018, re-runnable). Starting a week that already has a review opens it. Future weeks are refused. The list page offers Review last week (the usual Monday meeting) and Review this week so far.
- **Who:** anyone who can see the whole team (`canSeeAll`) can read reviews; owners and managers start, edit, add commitments and finish. Salespeople in a private workspace are pointed to their task list, where their commitments are.
- **Sections, in meeting order:** team summary (from the performance report), last week's commitments and how they went, each person (numbers, goals, notes), outstanding client work, blockers and meeting notes, commitments for next week.
- **Outstanding client work** is every open task on a business in a stage of the `won` group, found by group, never by stage name.
- **Commitments become tasks.** Adding one creates a manual task owned by that person, due on the chosen day (default Friday of the week after the review, never before today), with a note naming the meeting, plus a `task.created` event. The commitment's status (done, open, overdue, removed) is read live from its task, so next week's review shows how it went. Removing a commitment while the review is a draft soft deletes it and its task unless the task is already done.
- **Finishing saves a snapshot** (`snapshot` jsonb: the team report and the client work list) and locks the review. It is one conditional update, so a second press gets "Already finished." Finished reviews always show the snapshot, so later activity never changes history. Commitments keep updating, since they are about the week after.
- **Per-person notes** are a jsonb map on the review, trimmed, blank ones dropped, limited to current members.
- **Tested on real SQL:** `services/reviews.integration.test.ts` runs the performance and review services against PGlite with every migration applied (Neon batches run in order there). It covers the report numbers, time zone day boundaries, commitments to tasks, removal, client work by stage group, snapshot locking and last week's commitment status.

## Fulfillment workflow (Dec 2026, Operations Upgrade phase 3)
- **A workflow is data, not code.** `workflow_templates.definition` holds phases and steps (`workflowDef` in `@grove/core` workflow.ts, validated: unique keys, known phases, known dependencies, no loops). Each step has a trigger (`start` or `signed`), dependencies, an assignee rule, days to finish, an optional link it is finished with (`demo` or `live`) and an optional activity it records. Agencies get a starter workflow (demo, onboarding, build, client review, launch) the first time it is needed; other industries get none and are untouched. No person, price or business is named anywhere.
- **Runs copy the definition** (`workflow_runs.definition`), so editing the workflow never breaks a business already part way through. One active run per business (partial unique index). Step state lives in `workflow_run_steps` (waiting, ready, done, skipped), with the link and who finished it.
- **Ready steps become ordinary tasks** (kind manual, with `workflow_run_id` and `workflow_step_key`), so Today, Tasks, Performance and the phone app work unchanged. The rules (`planAdvance`, `initialStatuses`, `assigneeFor`, `waitingOn`) are pure and tested.
- **Triggers.** Request demo on a business starts a run (`demo.requested`, counted as the requester's work). Moving a business into a stage in the `won` group marks it signed: an active run opens onboarding, and a business with no run starts one with the demo steps skipped. A business that already finished a workflow is not started again. Found by stage group, never by name.
- **Undo** covers Request demo (the run is removed), the move to a client stage (onboarding tasks removed, signing cleared) and finishing a step (step and run put back, next tasks removed). The undo token records the exact step rows to restore. The live link and launch date stay after an undo of go live, since they are ordinary business fields.
- **Ownership is separate from assignment.** New `tasks.follows_owner` (default true, so every existing task behaves as before). Steps given to "Business owner" follow the business; steps given to a person, or any task handed off by hand, do not. Changing the owner, claiming a lead, and stage changes (including Do Not Contact clearing tasks) only touch tasks that follow the owner (`openTasksFor` filters them), so a developer's build is never moved or cancelled by sales activity.
- **Links.** A step with `requiresUrl` cannot be finished without a valid http(s) link, checked before anything is written. The link is kept on the step; a live link also sets the business's live site and, if empty, its launch date (`site.launched`). Today and Tasks show a link box instead of completing straight away. The phone API accepts an optional `{ url }` body on complete; older phone apps get a clear error for these steps only.
- **Blocked and hand-off.** Any open task can be marked blocked with a reason (`tasks.blocked_reason`); it stays on the list with a Blocked pill. Owners and managers can give any task to someone else; others can hand off their own. Hand-offs are undoable and logged as `task.reassigned`.
- **Settings** at `/workflow` (owners and managers): per step, Business owner, Whoever starts it, or a named person, and days to finish. New runs use it.
- **Workflow tasks cannot be deleted like reminders**; Stop workflow on the business page (owners and managers) removes the open ones and keeps finished history.
- **Ongoing support** after launch is the existing client check-in cadence of the won stage.
- Migration 0019: three tables and four nullable or defaulted task columns, additive and re-runnable. `services/workflow.integration.test.ts` runs the whole demo-to-launch flow on PGlite, including undo, owner change, Do Not Contact, blocking, hand-off and a business signing with no demo.

## Package checklists and the workflow editor (Dec 2026, Operations Upgrade phase 4)
- **Packages and add-ons live in the workflow, not in code.** `definition.packages` and `definition.addOns` are lists of `{ key, label }` owned by the workspace. No prices are stored: billing stays where it is (no second billing system). Steps can be limited with `forPackages` (any of these packages; empty means all) and `forAddOns` (at least one of these add-ons; empty means none needed). The validator refuses references to unknown packages or add-ons.
- **A business's package is its existing Subscription tier**, matched to a package label ignoring case, spaces, hyphens and underscores (`selectionFor`). The tier list is the existing database enum, so we did not add a second package field; a workspace whose packages are not tiers is future work. Add-ons are a new `contacts.add_ons` text array (migration 0020, additive), picked under Site and plan on the business page. The phone API accepts an array or a `|` joined string.
- **No package set means package-limited steps stay in**, so work never silently disappears because a tier was not filled in. Add-on steps need the add-on.
- **Changing package or add-ons mid-run re-plans** (`reselect`): steps that now apply come back (and become tasks if ready), open steps that no longer apply are skipped and their tasks removed, finished steps never change, and the demo skip for runs that started at signing is kept. The business page shows "Not in package" for those steps and the package and add-ons the run is following.
- **The starter** gains Ultra-Lite, Basic, Growth and Elite packages (labels only, matching the tiers), two example add-ons (online store, online booking) with their own build steps, and two package-limited launch steps (Google Business Profile for Growth and Elite, local SEO for Elite). All of it is editable data.
- **Existing workflows are never overwritten.** A workspace that already saved a workflow keeps it; the editor offers "Add the starter packages and steps", which merges in only what is missing (`mergeStarter`), keyed by key, and leaves out steps whose phase or dependencies are gone.
- **The editor at `/workflow`** edits everything: name, packages, add-ons, phases, and per step the title, phase, when it starts, what it waits on, who does it, days, the link it is finished with, what it counts as, and which packages or add-ons it is for. Removing a package, add-on or step also removes references to it. The server validates the whole definition (keys, phases, dependencies, loops, package and add-on references) and that every named person is on the team. Running workflows keep their copy.
- **Any industry can use workflows.** Workspaces without a starter see "Create a workflow", which starts a blank one. Industries other than agency are otherwise untouched.

## Simpler Grove, phase 1: interface (Dec 2026)
- **Primary navigation stays at six:** Today, Pipeline, Businesses, Tasks, Map, Performance. Phones keep the first five as tabs.
- **Workspace Settings is one collapsible sidebar section** for owners and managers, closed unless you are on a settings page. It has five groups (Business process, Outreach and templates, Packages and services, Team and permissions, Integrations and imports) defined once in `components/app/settingsGroups.ts`. Each group is a landing page at `/settings/[group]` that links the existing pages, so every older address (`/workflow`, `/cadence`, `/templates`, `/email`, `/team`, `/import`) keeps working. The account menu shows the same groups on phones. Packages and add-ons link straight to their sections of the workflow editor (`/workflow#packages`, `/workflow#add-ons`).
- **Today is one prioritized list.** Unclaimed website leads and new replies first, then task groups from `planToday` in `@grove/core` (pure, tested): Overdue, Due today, Build work (workflow steps due later this week), Blocked (any date, pulled out so it never hides doable work), Meeting commitments (due later this week), then Coming up collapsed. Each task lands in exactly one group. Rows show Build and Commitment pills, and the assignee's name in the Everyone view. Message templates stay inline on each row. The Automation switch and the stage summary left Today: the switch lives on Follow-up cadence and Email sending, the counts on Pipeline.
- **Meeting commitments are found by their task**, an `exists` check on `meeting_commitments.task_id` in the task query. No new column.
- **The business page leads with what matters:** name, stage, owner, package and add-ons, a journey bar, the next task (title, date, who) and blockers. Then customer details beside tasks, replies and the communication timeline. The fulfillment checklist, follow-up plan and files are folded sections; the checklist starts open only when no workflow is running, so Request demo stays one click away.
- **The journey bar is read, not stored.** `journey()` in `@grove/core` builds it from the stage group and the run's step statuses: Lead, then the workflow's own phases (skipped phases left out, the current one shows "n of m"), then Active client. No stage or phase name is used in code, so it works for any workflow. Parked businesses show it greyed with the stage name.
- **No schema change in this phase.**
- **Next (phase 2):** outcome-based completion, pausing the cadence when a demo is requested, a Builder team capability with a claimable build pool and workload view, and renaming the Ultra-Lite package and tier to Starter (decided 2026-12-19) through an additive migration.

## Import merging, notes and accurate totals (Dec 2026)
- **Every row gets exactly one result**: created, updated, unchanged, skipped or failed. Blank rows inside the file count as skipped, so row numbers match the spreadsheet (the parser no longer drops blank lines, which used to shift every later row number). Trailing empty lines are not rows. The totals always add up to rows processed, and the screen shows the sum.
- **Import-wide strategy** for businesses already in Grove: fill missing info and review conflicts (default), fill missing info only, prefer the file's info, or skip them. Each row can override it (merge, fill, replace, keep Grove's, skip, add as new) and each conflicting field can pick Grove's or the file's value. An empty cell never erases a value.
- **Matching** uses a loose name (case, punctuation, "&", a leading "The" and a trailing LLC, Inc, Co and similar don't count) and the phone. Same name, or same name and phone, is a clear match. Same phone with a different name, same name with a different phone, or more than one business is a possible match: it is skipped until someone chooses, and the import refuses to run while any are open.
- **Repeat rows in the same file** are combined into the first one. A different value on the repeat is kept in the notes ("From row 7, Phone: ...") instead of being lost.
- **Notes**: add under Grove's (default), keep Grove's, or replace. Line breaks are kept, `\r\n` is cleaned to `\n`, and a note already there (line by line, ignoring spacing and case) is never added twice, so a reimport is a no-op. Empty notes in Grove are filled whatever the mode. Notes over 10,000 characters are cut instead of failing the row. Columns with "note" or "comment" in the header are guessed as Notes first ("Last contact notes" used to land in Last contacted).
- **Never touched on existing businesses**: owner, stage, cadence, tasks, files, activity history, workflow and client data. Each update logs one activity with what was filled, the old value of anything replaced, and the full previous notes when notes are replaced.
- **Safe writes**: one import at a time per workspace (`workspaces.import_started_at`, taken over after 10 minutes if an import crashed). The plan is rebuilt after taking the lock, so a second import or a double click sees what the first one saved. Each update only applies if the business has not changed since it was read; otherwise that row fails with a clear reason. A batch that fails marks its rows failed and the rest carry on.
- **Failed rows** download as a CSV with the original columns plus a "Grove error" column, to fix and import again.
- **Steps**: Upload, Match columns, Check rows (errors and possible matches), Existing (strategy, notes, side by side review), Confirm (exact outcome counts), then results.
