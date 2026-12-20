import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

const id = () => uuid("id").primaryKey().$defaultFn(() => uuidv7());
const stamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
};

// ---------- Better Auth tables (names and columns follow Better Auth's Drizzle schema) ----------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  // Grove extras
  timezone: text("timezone"),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---------- Grove ----------

export const accountType = pgEnum("account_type", ["door_to_door", "small_business", "big_business", "dealership"]);
export const role = pgEnum("role", ["owner", "manager", "salesperson"]);
export const stageGroup = pgEnum("stage_group", ["active", "won", "parked"]);
export const cadenceBehavior = pgEnum("cadence_behavior", ["start", "stop", "none"]);
export const channel = pgEnum("channel", ["email", "call", "text"]);
export const taskKind = pgEnum("task_kind", ["followup", "decide", "manual", "client", "resurface"]);
export const activityType = pgEnum("activity_type", ["call", "text", "email", "note", "reply", "stage", "system"]);
export const tier = pgEnum("tier", ["Ultra-Lite", "Basic", "Growth", "Elite"]);

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text("name").notNull(),
  accountType: accountType("account_type").notNull().default("small_business"),
  timezone: text("timezone").notNull().default("America/Los_Angeles"),
  template: text("template").notNull().default("agency"),
  // "team": salespeople see everything. "own": salespeople see only their own businesses and tasks.
  visibility: text("visibility").notNull().default("team"),
  // Email follow-up steps send on their own from each owner's connected Google account.
  autoEmail: boolean("auto_email").notNull().default(false),
  // Added under every follow-up email: opt-out line and mailing address. Merge fields allowed.
  emailFooter: text("email_footer"),
  // Set while a CSV import is writing, so two imports in the same workspace never run at once. Cleared when it ends.
  importStartedAt: timestamp("import_started_at", { withTimezone: true }),
  ...stamps,
});

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    role: role("role").notNull().default("salesperson"),
    color: text("color").notNull().default("#4FB39C"),
    ...stamps,
  },
  (t) => [uniqueIndex("memberships_ws_user").on(t.workspaceId, t.userId), index("memberships_user").on(t.userId)],
);

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    position: integer("position").notNull(),
    color: text("color").notNull(),
    group: stageGroup("group").notNull(),
    cadenceBehavior: cadenceBehavior("cadence_behavior").notNull().default("none"),
    checkinDays: integer("checkin_days"),
    resurfaceDays: integer("resurface_days"),
    clearsTasks: boolean("clears_tasks").notNull().default(false),
    isDefaultNew: boolean("is_default_new").notNull().default(false),
    ...stamps,
  },
  (t) => [uniqueIndex("stages_ws_key").on(t.workspaceId, t.key)],
);

export const cadenceSteps = pgTable(
  "cadence_steps",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    day: integer("day").notNull(),
    channel: channel("channel").notNull(),
    position: integer("position").notNull(),
    ...stamps,
  },
  (t) => [index("cadence_steps_ws").on(t.workspaceId)],
);

// The UI calls these "Businesses".
export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    niche: text("niche"),
    source: text("source"),
    stageId: uuid("stage_id").notNull().references(() => pipelineStages.id),
    ownerId: text("owner_id").notNull().references(() => user.id),
    contactName: text("contact_name"),
    contactRole: text("contact_role"),
    phone: text("phone"),
    email: text("email"),
    website: text("website"),
    social: text("social"),
    /** One line street address. Used for the map. */
    address: text("address"),
    /** Area for filtering and sorting: the city read from the address ("..., Everett, WA 98201" -> "Everett"). Fix the address to fix it. */
    city: text("city").generatedAlwaysAs(sql`initcap(lower(btrim(substring(address from '(?i)([^,]+),\\s*[A-Z]{2}(\\s|,|$)'))))`),
    /** Map coordinates for `address`. Valid only while geocodedAddress equals address. */
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    /** The address the last geocode attempt used. Equal to address with no lat means it was not found. */
    geocodedAddress: text("geocoded_address"),
    notes: text("notes"),
    tier: tier("tier"),
    /** Add-on keys from the workspace's workflow (online store, booking, and so on). */
    addOns: text("add_ons").array().notNull().default(sql`'{}'::text[]`),
    siteUrl: text("site_url"),
    launchDate: date("launch_date", { mode: "string" }),
    checkinFrequencyDays: integer("checkin_frequency_days"),
    cadenceActive: boolean("cadence_active").notNull().default(false),
    cadenceDone: uuid("cadence_done").array().notNull().default(sql`'{}'::uuid[]`),
    cadenceStartedOn: date("cadence_started_on", { mode: "string" }),
    /** Off means this business's email steps stay manual even when the workspace sends automatically. */
    autoEmail: boolean("auto_email").notNull().default(true),
    /** Website demo requests wait here until a teammate claims them. ownerId holds a placeholder owner meanwhile. */
    unclaimed: boolean("unclaimed").notNull().default(false),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").references(() => user.id),
    ...stamps,
  },
  (t) => [
    index("contacts_ws_stage").on(t.workspaceId, t.stageId),
    index("contacts_owner").on(t.ownerId),
    index("contacts_ws_updated").on(t.workspaceId, t.updatedAt),
    index("contacts_ws_city").on(t.workspaceId, t.city),
    index("contacts_ws_unclaimed").on(t.workspaceId, t.createdAt).where(sql`${t.unclaimed} and ${t.deletedAt} is null`),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    kind: taskKind("kind").notNull(),
    channel: channel("channel"),
    title: text("title").notNull(),
    note: text("note"),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    doneAt: timestamp("done_at", { withTimezone: true }),
    cadenceStepId: uuid("cadence_step_id").references(() => cadenceSteps.id),
    /** Set when the automatic sender picks the task up, so it is never sent twice. */
    autoSentAt: timestamp("auto_sent_at", { withTimezone: true }),
    ownerId: text("owner_id").notNull().references(() => user.id),
    /** True for tasks that move when the business changes owner. Workflow tasks given to a set person are false. */
    followsOwner: boolean("follows_owner").notNull().default(true),
    /** Set when someone marks the task blocked. It stays open and on their list. */
    blockedReason: text("blocked_reason"),
    /** The fulfillment workflow step this task carries out, if any. */
    workflowRunId: uuid("workflow_run_id"),
    workflowStepKey: text("workflow_step_key"),
    /** Who actually pressed Done. Null for automatic completions and for tasks finished before this was tracked. */
    completedBy: text("completed_by").references(() => user.id),
    createdBy: text("created_by").references(() => user.id),
    ...stamps,
  },
  (t) => [
    index("tasks_ws_due_open").on(t.workspaceId, t.dueDate).where(sql`${t.doneAt} is null and ${t.deletedAt} is null`),
    index("tasks_contact").on(t.contactId),
    index("tasks_ws_updated").on(t.workspaceId, t.updatedAt),
    index("tasks_ws_done").on(t.workspaceId, t.doneAt).where(sql`${t.doneAt} is not null and ${t.deletedAt} is null`),
    index("tasks_workflow_run").on(t.workflowRunId),
  ],
);

export const activities = pgTable(
  "activities",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    /** Null for work not tied to a business: a reminder with no business, or something done outside Grove. */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    type: activityType("type").notNull(),
    body: text("body").notNull(),
    /** The person who did it. Null when Grove did it on its own (origin "automated"). */
    actorId: text("actor_id").references(() => user.id),
    /** What happened, from ACTIVITY_ACTIONS in @grove/core. Null on rows written before tracking began. */
    action: text("action"),
    /** "human" or "automated". Null on rows written before tracking began, so they are never guessed at. */
    origin: text("origin"),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /** The day it happened when logged after the fact. Otherwise reports use created_at in the workspace time zone. */
    occurredOn: date("occurred_on", { mode: "string" }),
    /** False for events that are only for reports (task created, task reassigned), so the business timeline is unchanged. */
    onTimeline: boolean("on_timeline").notNull().default(true),
    /** Unique per workspace while live, so a retry or a double tap records an event once. */
    dedupeKey: text("dedupe_key"),
    ...stamps,
  },
  (t) => [
    index("activities_contact_created").on(t.contactId, t.createdAt.desc()),
    index("activities_ws_updated").on(t.workspaceId, t.updatedAt),
    index("activities_ws_created").on(t.workspaceId, t.createdAt).where(sql`${t.deletedAt} is null`),
    uniqueIndex("activities_ws_dedupe").on(t.workspaceId, t.dedupeKey).where(sql`${t.dedupeKey} is not null and ${t.deletedAt} is null`),
  ],
);

// Files attached to a business. The bytes live in a private Vercel Blob store;
// downloads always go through /api/files/[id], which checks the workspace.
export const contactFiles = pgTable(
  "contact_files",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    blobPathname: text("blob_pathname").notNull(),
    name: text("name").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    createdBy: text("created_by").references(() => user.id),
    ...stamps,
  },
  (t) => [index("contact_files_contact").on(t.contactId), index("contact_files_ws_updated").on(t.workspaceId, t.updatedAt)],
);

export const waitlistSignups = pgTable("waitlist_signups", {
  id: id(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Message templates a business edits for its own follow-ups. Merge fields look like {{business}}.
export const messageTemplates = pgTable(
  "message_templates",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    channel: channel("channel").notNull(),
    // The cadence day this message is used for. Null means any day on that channel.
    day: integer("day"),
    subject: text("subject"),
    body: text("body").notNull(),
    createdBy: text("created_by").references(() => user.id),
    ...stamps,
  },
  (t) => [index("message_templates_ws").on(t.workspaceId, t.channel)],
);

// An owner invites a teammate by email. When that email signs up, they join with this role.
export const invites = pgTable(
  "invites",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: role("role").notNull().default("salesperson"),
    invitedBy: text("invited_by").references(() => user.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    ...stamps,
  },
  (t) => [uniqueIndex("invites_ws_email").on(t.workspaceId, t.email), index("invites_email").on(t.email)],
);

// One row per workspace. The plan and status are what Grove checks; Stripe keeps them current through its webhook.
export const subscriptions = pgTable("subscriptions", {
  id: id(),
  workspaceId: uuid("workspace_id").notNull().unique().references(() => workspaces.id, { onDelete: "cascade" }),
  plan: text("plan").notNull().default("solo"),
  status: text("status").notNull().default("incomplete"),
  interval: text("interval").notNull().default("month"),
  // Rooftops for dealership, otherwise unused.
  units: integer("units").notNull().default(1),
  // Users covered by an Evergreen website package when plan is "included".
  includedSeats: integer("included_seats").notNull().default(1),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  trialEndsOn: text("trial_ends_on"),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  ...stamps,
}, (t) => [index("subscriptions_stripe_customer").on(t.stripeCustomerId)]);

// Request counters for rate limiting. Better Auth reads and writes this table for its own endpoints (so limits hold
// across Vercel instances), and lib/rate-limit.ts uses it for the QR login endpoints.
export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// A phone that has allowed Grove to send reminders. One row per Expo push token.
export const pushDevices = pgTable("push_devices", {
  id: id(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  platform: text("platform").notNull().default("ios"),
  ...stamps,
}, (t) => [index("push_devices_user").on(t.userId)]);

// Log in on the web by scanning a QR code with the phone app. Only hashes of the code and the
// poll secret are stored. The one-time token is cleared the moment the web browser collects it.
export const qrLogins = pgTable(
  "qr_logins",
  {
    id: id(),
    codeHash: text("code_hash").notNull().unique(),
    pollHash: text("poll_hash").notNull(),
    status: text("status", { enum: ["pending", "approved", "used"] }).notNull().default("pending"),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    oneTimeToken: text("one_time_token"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("qr_logins_expires").on(t.expiresAt)],
);

// A teammate's Google account, used to send follow-up emails from their own address.
export const googleConnections = pgTable("google_connections", {
  id: id(),
  userId: text("user_id").notNull().unique().references(() => user.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  /** AES-256-GCM encrypted with GROVE_TOKEN_KEY. Never sent to the browser. */
  refreshToken: text("refresh_token").notNull(),
  /** Last send error, shown to the person so they can reconnect. Cleared on success. */
  lastError: text("last_error"),
  /** True when the person allowed Grove to read mail, for spotting lead replies. */
  canRead: boolean("can_read").notNull().default(false),
  /** Up to when this inbox has been checked for replies. */
  repliesCheckedAt: timestamp("replies_checked_at", { withTimezone: true }),
  ...stamps,
});

// Emails a lead sent to a teammate's connected Gmail, found by the reply check.
export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    /** Whose inbox it arrived in. */
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    gmailId: text("gmail_id").notNull(),
    threadId: text("thread_id"),
    fromEmail: text("from_email").notNull(),
    subject: text("subject"),
    /** The new part of the reply, quoted history removed. Capped at 20,000 characters. */
    body: text("body").notNull().default(""),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    ...stamps,
  },
  (t) => [uniqueIndex("inbound_emails_user_gmail").on(t.userId, t.gmailId), index("inbound_emails_contact").on(t.contactId, t.receivedAt)],
);

/**
 * Demo requests from the Evergreen website (POST /api/inbound/leads). One row per
 * accepted request, so ad attribution (gclid etc.) stays queryable for offline conversions.
 */
export const inboundLeads = pgTable(
  "inbound_leads",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    /** Set once the business is created or matched. Null only while the request is being handled. */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    /** True when it matched a business from the last 30 days instead of creating one. */
    repeat: boolean("repeat").notNull().default(false),
    email: text("email"),
    phone: text("phone"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmTerm: text("utm_term"),
    utmContent: text("utm_content"),
    gclid: text("gclid"),
    gbraid: text("gbraid"),
    wbraid: text("wbraid"),
    landingPage: text("landing_page"),
    formPlacement: text("form_placement"),
    ...stamps,
  },
  (t) => [
    uniqueIndex("inbound_leads_ws_key").on(t.workspaceId, t.idempotencyKey),
    index("inbound_leads_contact").on(t.contactId),
    index("inbound_leads_ws_created").on(t.workspaceId, t.createdAt),
  ],
);


// Weekly goals per teammate, set by owners and managers. Metric keys come from GOAL_METRICS in @grove/core.
export const memberGoals = pgTable(
  "member_goals",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    metric: text("metric").notNull(),
    /** Per Monday to Sunday week. Reports over other ranges scale it. */
    weeklyTarget: integer("weekly_target").notNull(),
    setBy: text("set_by").references(() => user.id),
    ...stamps,
  },
  (t) => [uniqueIndex("member_goals_ws_user_metric").on(t.workspaceId, t.userId, t.metric).where(sql`${t.deletedAt} is null`)],
);

// The weekly team meeting. One per workspace per week. Drafts use live numbers; completing saves a snapshot so the
// record never changes when later data does.
export const meetingReviews = pgTable(
  "meeting_reviews",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    /** The Monday to Sunday week being reviewed. */
    weekFrom: date("week_from", { mode: "string" }).notNull(),
    weekTo: date("week_to", { mode: "string" }).notNull(),
    status: text("status", { enum: ["draft", "completed"] }).notNull().default("draft"),
    notes: text("notes"),
    blockers: text("blockers"),
    /** Notes per teammate, keyed by user id. */
    memberNotes: jsonb("member_notes").$type<Record<string, string>>().notNull().default({}),
    /** The team report as it stood when the review was completed. */
    snapshot: jsonb("snapshot"),
    createdBy: text("created_by").references(() => user.id),
    completedBy: text("completed_by").references(() => user.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...stamps,
  },
  (t) => [uniqueIndex("meeting_reviews_ws_week").on(t.workspaceId, t.weekFrom).where(sql`${t.deletedAt} is null`)],
);

// What someone said they will do next week. Each one becomes an assigned task, so it shows on their Today.
export const meetingCommitments = pgTable(
  "meeting_commitments",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    reviewId: uuid("review_id").notNull().references(() => meetingReviews.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    createdBy: text("created_by").references(() => user.id),
    ...stamps,
  },
  (t) => [index("meeting_commitments_review").on(t.reviewId), index("meeting_commitments_ws_user").on(t.workspaceId, t.userId)],
);

// Fulfillment workflows. A template is a list of steps with dependencies (validated by workflowDef in @grove/core),
// owned by the workspace like its stages. A run is one business going through it; each ready step is a task.
export const workflowTemplates = pgTable(
  "workflow_templates",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    /** WorkflowDef: phases and steps. */
    definition: jsonb("definition").notNull(),
    ...stamps,
  },
  (t) => [uniqueIndex("workflow_templates_ws_key").on(t.workspaceId, t.key).where(sql`${t.deletedAt} is null`)],
);

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").notNull().references(() => workflowTemplates.id),
    /** The definition as it was when the run started, so later edits never break a run in progress. */
    definition: jsonb("definition").notNull(),
    status: text("status", { enum: ["active", "completed", "cancelled"] }).notNull().default("active"),
    startedVia: text("started_via", { enum: ["demo", "signed"] }).notNull(),
    startedBy: text("started_by").references(() => user.id),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...stamps,
  },
  (t) => [
    uniqueIndex("workflow_runs_one_active").on(t.contactId).where(sql`${t.status} = 'active' and ${t.deletedAt} is null`),
    index("workflow_runs_ws").on(t.workspaceId, t.status),
  ],
);

export const workflowRunSteps = pgTable(
  "workflow_run_steps",
  {
    id: id(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull().references(() => workflowRuns.id, { onDelete: "cascade" }),
    stepKey: text("step_key").notNull(),
    status: text("status", { enum: ["waiting", "ready", "done", "skipped"] }).notNull().default("waiting"),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /** The demo or live link given when the step was finished. */
    url: text("url"),
    completedBy: text("completed_by").references(() => user.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...stamps,
  },
  (t) => [uniqueIndex("workflow_run_steps_run_key").on(t.runId, t.stepKey), index("workflow_run_steps_task").on(t.taskId)],
);
