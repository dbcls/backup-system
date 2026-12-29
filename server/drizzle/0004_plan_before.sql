ALTER TABLE "plan" ADD COLUMN "before" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD COLUMN "before" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD COLUMN "max_removed" smallint;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD COLUMN "lock_file" text;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD COLUMN "credentials_file" text;--> statement-breakpoint
ALTER TABLE "plan_policy" ADD CONSTRAINT "plan_policy_max_removed" CHECK ("plan_policy"."max_removed" between 0 and 100);