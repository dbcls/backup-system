import { boolean, index, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core"

import { createdAt, instant, primaryId } from "./common"

/** A link to the documents or the repository of a service. */
export interface ServiceLink {
  name: string
  /** An address that a browser opens over HTTP or HTTPS. */
  url: string
}

/**
 * One service.
 *
 * **The id never changes.** It is the `service.id` of the configuration file on
 * the hosts and the name of the place of the service at every destination.
 *
 * **A row is never deleted.** A service that ended keeps its row with
 * `endedAt`, so that the list of destinations can go on showing the size that
 * the service still uses there.
 */
export const service = pgTable("service", {
  id: primaryId(),
  label: text().notNull(),
  /** False when the owner chose, at registration, not to back the service up. */
  backup: boolean().notNull().default(true),
  /** In the order the owner put them. Shown only, never searched one by one. */
  links: jsonb().$type<ServiceLink[]>().notNull().default([]),
  /**
   * What `zuke` on the hosts of the service authenticates with. **Stored as
   * it is, not as a hash**, because the Zuke server writes the same token into
   * every configuration file it puts out. All it allows is sending the scan
   * results and the run results of this one service.
   */
  token: text().notNull().unique(),
  endedAt: instant(),
  createdAt: createdAt(),
})

/**
 * One owner of one service.
 *
 * An owner is added by the name of their DDBJ account, which is all that the
 * person adding them knows. The row then has no `keycloakSub`. The first time
 * somebody with that account name is signed in, the row gets their `sub`, and
 * from then on only the `sub` is compared: a later rename of the account
 * keeps them an owner.
 */
export const serviceOwner = pgTable("service_owner", {
  id: primaryId(),
  serviceId: uuid().notNull().references(() => service.id, { onDelete: "cascade" }),
  /** In lower case, as Keycloak keeps a username. */
  accountName: text().notNull(),
  keycloakSub: text(),
  createdAt: createdAt(),
}, (t) => [
  unique().on(t.serviceId, t.accountName),
  index().on(t.keycloakSub),
  index().on(t.accountName),
])
