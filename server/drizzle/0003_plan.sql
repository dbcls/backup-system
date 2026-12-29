CREATE TABLE "plan" (
	"service_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	"saved_by_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_choice" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"service_id" uuid NOT NULL,
	"host" text NOT NULL,
	"path" text NOT NULL,
	"policy_id" uuid,
	"source_name" text,
	CONSTRAINT "plan_choice_source_name_with_policy" CHECK (("plan_choice"."policy_id" is null) = ("plan_choice"."source_name" is null))
);
--> statement-breakpoint
CREATE TABLE "plan_policy" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"service_id" uuid NOT NULL,
	"name" text NOT NULL,
	"every_days" smallint NOT NULL,
	"keep_snapshots" integer NOT NULL,
	"destination" text,
	"start_minute" smallint NOT NULL,
	"weekday" smallint,
	"slot" smallint NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "plan_policy_serviceId_name_unique" UNIQUE("service_id","name"),
	CONSTRAINT "plan_policy_serviceId_slot_unique" UNIQUE("service_id","slot"),
	CONSTRAINT "plan_policy_every_days" CHECK ("plan_policy"."every_days" between 1 and 31),
	CONSTRAINT "plan_policy_keep_snapshots" CHECK ("plan_policy"."keep_snapshots" >= 1),
	CONSTRAINT "plan_policy_start_minute" CHECK ("plan_policy"."start_minute" between 0 and 1439),
	CONSTRAINT "plan_policy_weekday" CHECK (("plan_policy"."every_days" = 7 and "plan_policy"."weekday" between 0 and 6) or ("plan_policy"."every_days" <> 7 and "plan_policy"."weekday" is null))
);
--> statement-breakpoint
ALTER TABLE "scan_directory" ADD COLUMN "small_files" bigint;--> statement-breakpoint
ALTER TABLE "scan_directory" ADD COLUMN "small_bytes" bigint;--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_choice" ADD CONSTRAINT "plan_choice_service_id_plan_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."plan"("service_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_choice" ADD CONSTRAINT "plan_choice_policy_id_plan_policy_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."plan_policy"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD CONSTRAINT "plan_policy_service_id_plan_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."plan"("service_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD CONSTRAINT "plan_policy_destination_destination_name_fk" FOREIGN KEY ("destination") REFERENCES "public"."destination"("name") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_choice_directory" ON "plan_choice" USING btree ("service_id","host",md5("path"));--> statement-breakpoint
CREATE UNIQUE INDEX "plan_choice_source_name" ON "plan_choice" USING btree ("service_id","source_name");