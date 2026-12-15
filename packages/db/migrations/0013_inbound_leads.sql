CREATE TABLE "inbound_leads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"contact_id" uuid,
	"idempotency_key" text NOT NULL,
	"repeat" boolean DEFAULT false NOT NULL,
	"email" text,
	"phone" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"utm_term" text,
	"utm_content" text,
	"gclid" text,
	"gbraid" text,
	"wbraid" text,
	"landing_page" text,
	"form_placement" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "unclaimed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_leads" ADD CONSTRAINT "inbound_leads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_leads" ADD CONSTRAINT "inbound_leads_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_leads_ws_key" ON "inbound_leads" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "inbound_leads_contact" ON "inbound_leads" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "inbound_leads_ws_created" ON "inbound_leads" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "contacts_ws_unclaimed" ON "contacts" USING btree ("workspace_id","created_at") WHERE "contacts"."unclaimed" and "contacts"."deleted_at" is null;