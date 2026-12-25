CREATE TYPE "public"."event_action" AS ENUM('grant-admin', 'revoke-admin', 'register-service', 'add-owner', 'remove-owner', 'reissue-token');--> statement-breakpoint
CREATE TABLE "event" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_sub" text NOT NULL,
	"actor_account_name" text NOT NULL,
	"actor_name" text NOT NULL,
	"action" "event_action" NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "event_subject_type_subject_id_index" ON "event" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "event_occurred_at_index" ON "event" USING btree ("occurred_at");