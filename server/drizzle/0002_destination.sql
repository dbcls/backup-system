ALTER TYPE "public"."event_action" ADD VALUE 'register-destination';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'update-destination';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'close-destination';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'reopen-destination';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'delete-destination';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'register-notification-target';--> statement-breakpoint
ALTER TYPE "public"."event_action" ADD VALUE 'delete-notification-target';--> statement-breakpoint
CREATE TABLE "destination" (
	"name" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"endpoint" text,
	"bucket" text,
	"prefix" text,
	"region" text,
	"storage_class" text,
	"host" text,
	"path" text,
	"capacity_bytes" bigint,
	"price_source" text NOT NULL,
	"storage_yen_per_tib_month" double precision,
	"restore_yen_per_tib" double precision,
	"description" text DEFAULT '' NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "destination_type" CHECK ("destination"."type" in ('s3', 'remote', 'local')),
	CONSTRAINT "destination_price_source" CHECK ("destination"."price_source" in ('manual', 'aws')),
	CONSTRAINT "destination_place" CHECK (
    ("destination"."type" = 's3' and "destination"."endpoint" is not null and "destination"."bucket" is not null and "destination"."host" is null and "destination"."path" is null)
    or ("destination"."type" = 'remote' and "destination"."host" is not null and "destination"."path" is not null
        and "destination"."endpoint" is null and "destination"."bucket" is null and "destination"."prefix" is null and "destination"."region" is null and "destination"."storage_class" is null)
    or ("destination"."type" = 'local' and "destination"."path" is not null and "destination"."host" is null
        and "destination"."endpoint" is null and "destination"."bucket" is null and "destination"."prefix" is null and "destination"."region" is null and "destination"."storage_class" is null)
  ),
	CONSTRAINT "destination_prices" CHECK (
    ("destination"."price_source" = 'manual' and "destination"."storage_yen_per_tib_month" is not null and "destination"."restore_yen_per_tib" is not null)
    or ("destination"."price_source" = 'aws' and "destination"."type" = 's3' and "destination"."region" is not null and "destination"."storage_class" is not null
        and "destination"."storage_yen_per_tib_month" is null and "destination"."restore_yen_per_tib" is null)
  )
);
--> statement-breakpoint
CREATE TABLE "notification_target" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"type" text NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_target_url_unique" UNIQUE("url"),
	CONSTRAINT "notification_target_type" CHECK ("notification_target"."type" in ('slack'))
);
--> statement-breakpoint
CREATE TABLE "aws_price_list" (
	"region" text PRIMARY KEY NOT NULL,
	"prices" jsonb NOT NULL,
	"published_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exchange_rate" (
	"date" date PRIMARY KEY NOT NULL,
	"yen_per_usd" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_fetch" (
	"source" text PRIMARY KEY NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"succeeded_at" timestamp with time zone
);
