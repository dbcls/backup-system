CREATE TABLE "admin_invitation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_hash" text NOT NULL,
	"created_by_sub" text NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_by_sub" text,
	CONSTRAINT "admin_invitation_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "admin_user" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"keycloak_sub" text NOT NULL,
	"account_name" text NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "admin_user_keycloakSub_unique" UNIQUE("keycloak_sub")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_hash" text NOT NULL,
	"keycloak_sub" text NOT NULL,
	"account_name" text NOT NULL,
	"display_name" text NOT NULL,
	"id_token" text NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "session_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "host_config" (
	"service_id" uuid NOT NULL,
	"host" text NOT NULL,
	"config" jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "host_config_service_id_host_pk" PRIMARY KEY("service_id","host")
);
--> statement-breakpoint
CREATE TABLE "run" (
	"service_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"host" text NOT NULL,
	"policy" text NOT NULL,
	"status" text NOT NULL,
	"zuke_version" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"reason" text,
	"destination" text,
	"snapshot" text,
	"after_stopped_run" boolean,
	"changes_new" bigint,
	"changes_changed" bigint,
	"changes_removed" bigint,
	"changes_unchanged" bigint,
	"sent_files" bigint,
	"sent_bytes" bigint,
	"problems_unreadable" bigint,
	"problems_changing" bigint,
	"problems_name_too_long" bigint,
	"problems_missing_at_destination" bigint,
	"history_added_files" bigint,
	"history_added_bytes" bigint,
	"current_files" bigint,
	"current_bytes" bigint,
	"history_files" bigint,
	"history_bytes" bigint,
	"snapshots_count" integer,
	"snapshots_oldest" text,
	"snapshots_newest" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result_received_at" timestamp with time zone,
	CONSTRAINT "run_service_id_id_pk" PRIMARY KEY("service_id","id"),
	CONSTRAINT "run_status" CHECK ("run"."status" in ('running', 'success', 'partial', 'failure', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "scan" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"service_id" uuid NOT NULL,
	"host" text NOT NULL,
	"root" text NOT NULL,
	"scanned_at" timestamp with time zone NOT NULL,
	"depth" integer,
	"zuke_version" text NOT NULL,
	"directories" integer NOT NULL,
	"body_sha256" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_directory" (
	"scan_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"path" text NOT NULL,
	"parent" text,
	"files" bigint NOT NULL,
	"size" bigint NOT NULL,
	"changed_1d" bigint NOT NULL,
	"changed_7d" bigint NOT NULL,
	"changed_30d" bigint NOT NULL,
	"unreadable" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "scan_directory_scan_id_seq_pk" PRIMARY KEY("scan_id","seq")
);
--> statement-breakpoint
CREATE TABLE "service" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"label" text NOT NULL,
	"backup" boolean DEFAULT true NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token" text NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "service_owner" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"service_id" uuid NOT NULL,
	"account_name" text NOT NULL,
	"keycloak_sub" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_owner_serviceId_accountName_unique" UNIQUE("service_id","account_name")
);
--> statement-breakpoint
ALTER TABLE "host_config" ADD CONSTRAINT "host_config_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan" ADD CONSTRAINT "scan_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_directory" ADD CONSTRAINT "scan_directory_scan_id_scan_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."scan"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_owner" ADD CONSTRAINT "service_owner_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "session_keycloak_sub_index" ON "session" USING btree ("keycloak_sub");--> statement-breakpoint
CREATE INDEX "run_policy_started" ON "run" USING btree ("service_id","host","policy","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_service_host_root" ON "scan" USING btree ("service_id","host",md5("root"));--> statement-breakpoint
CREATE INDEX "scan_directory_parent" ON "scan_directory" USING btree ("scan_id",md5("parent"));--> statement-breakpoint
CREATE INDEX "service_owner_keycloak_sub_index" ON "service_owner" USING btree ("keycloak_sub");--> statement-breakpoint
CREATE INDEX "service_owner_account_name_index" ON "service_owner" USING btree ("account_name");