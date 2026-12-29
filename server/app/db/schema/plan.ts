import { sql } from "drizzle-orm"
import { check, integer, jsonb, pgTable, smallint, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core"

import { instant, primaryId } from "./common"
import { destination } from "./destination"
import { service } from "./service"

/**
 * A command that `zuke run` runs before it copies, as an owner typed it: one
 * line for a shell, the directory that it runs in, its environment variables
 * as lines of `NAME=value`, and the time that `zuke` waits for it. An empty
 * text is a value that the owner left to `zuke`.
 *
 * **The line is stored as it was typed**, so the screen shows it again as it
 * was. It becomes the `command` of a configuration file when the file is
 * written.
 */
export interface StoredCommand {
  line: string
  cwd: string
  env: string
  timeout: string
}

/**
 * What the owners of one service decided on the screen of the policies: one
 * row for a service, with its policies and its choices in the two tables
 * under it.
 *
 * **`revision` goes up by one with every save.** A save names the revision
 * that its screen read, and is refused when the row has another one by then:
 * two owners must not write over each other without knowing.
 *
 * **Nothing that is worked out from the plan is stored**: not the estimates,
 * not the configuration files, not the crontab lines. They are made whenever
 * they are shown, from the plan, the scan results and what the destinations
 * are at that moment.
 *
 * `before` are the commands before the copies of every policy, in the order
 * that they run in.
 */
export const plan = pgTable("plan", {
  serviceId: uuid().primaryKey().references(() => service.id, { onDelete: "cascade" }),
  revision: integer().notNull(),
  before: jsonb().$type<StoredCommand[]>().notNull().default([]),
  savedAt: instant().notNull(),
  /** The name of the DDBJ account of the owner who saved last. */
  savedByName: text().notNull(),
})

/**
 * One policy of a plan.
 *
 * **The key is an id and not the name**: an owner can give a policy another
 * name, and the choices of the directories stay with it.
 *
 * **The name is one of a kind in the service.** The place of a policy at a
 * destination is named by the service and the policy, with no host in it, so
 * two policies of one name would write over each other's snapshots.
 *
 * **The destination is one that an administrator registered**, or null while
 * the owner has not chosen one. A destination that a policy points to cannot
 * be deleted.
 *
 * `startMinute` is the time of day that the crontab line starts the policy
 * at, by the clock of the host, in minutes after midnight. `weekday` is the
 * day of a policy that runs every 7 days (0 is Sunday), and null for every
 * other interval.
 *
 * `slot` is the number of the color that the screens draw the policy with.
 * It stays with the policy, so removing one policy does not repaint the
 * others.
 *
 * `before` are the commands before the copies of this policy, in the order
 * that they run in. `maxRemoved`, `lockFile` and `credentialsFile` are the
 * fields of the same names of a configuration file, and null where the owner
 * left the value to `zuke`. Only a policy of an S3 destination has a
 * `credentialsFile`.
 */
export const planPolicy = pgTable("plan_policy", {
  id: primaryId(),
  serviceId: uuid().notNull().references(() => plan.serviceId, { onDelete: "cascade" }),
  name: text().notNull(),
  everyDays: smallint().notNull(),
  keepSnapshots: integer().notNull(),
  destination: text().references(() => destination.name, { onDelete: "restrict" }),
  startMinute: smallint().notNull(),
  weekday: smallint(),
  slot: smallint().notNull(),
  /** The place of the policy in the list on the screen. */
  position: smallint().notNull(),
  before: jsonb().$type<StoredCommand[]>().notNull().default([]),
  /** A percentage. */
  maxRemoved: smallint(),
  lockFile: text(),
  credentialsFile: text(),
}, (t) => [
  unique().on(t.serviceId, t.name),
  unique().on(t.serviceId, t.slot),
  check("plan_policy_every_days", sql`${t.everyDays} between 1 and 31`),
  check("plan_policy_keep_snapshots", sql`${t.keepSnapshots} >= 1`),
  check("plan_policy_start_minute", sql`${t.startMinute} between 0 and 1439`),
  check("plan_policy_max_removed", sql`${t.maxRemoved} between 0 and 100`),
  check("plan_policy_weekday", sql`(${t.everyDays} = 7 and ${t.weekday} between 0 and 6) or (${t.everyDays} <> 7 and ${t.weekday} is null)`),
])

/**
 * What an owner chose for one directory: a policy, or not to copy it (a null
 * `policyId`).
 *
 * **Only the directories that an owner chose have a row.** A directory with
 * no row follows the nearest directory above it that has one, and is not
 * copied when none above has one.
 *
 * **The key is the host and the absolute path, not a row of a scan result.**
 * A new scan replaces the rows of the one before, and the choices have to
 * outlive it. The unique index is on a hash of the path because a path can be
 * longer than an index entry may be.
 *
 * **`sourceName` is the `sources[].name` of the configuration file, and it is
 * decided once.** It names the directory of the source at the destination, so
 * another name would make `zuke run` send everything again. A directory that
 * is not copied has none.
 */
export const planChoice = pgTable("plan_choice", {
  id: primaryId(),
  serviceId: uuid().notNull().references(() => plan.serviceId, { onDelete: "cascade" }),
  host: text().notNull(),
  /** The absolute path of the directory on the host. */
  path: text().notNull(),
  policyId: uuid().references(() => planPolicy.id, { onDelete: "cascade" }),
  sourceName: text(),
}, (t) => [
  uniqueIndex("plan_choice_directory").on(t.serviceId, t.host, sql`md5(${t.path})`),
  // Two rows without a name do not collide: a unique index takes nulls as different.
  uniqueIndex("plan_choice_source_name").on(t.serviceId, t.sourceName),
  check("plan_choice_source_name_with_policy", sql`(${t.policyId} is null) = (${t.sourceName} is null)`),
])
