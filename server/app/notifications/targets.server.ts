/**
 * The places that the Zuke server sends its notifications to. Only an
 * administrator reads and changes them: the guard is in the route.
 *
 * **Every change is recorded** (`events.server.ts`), in the transaction that
 * makes it. **The address is never in a record**: a record cannot be removed,
 * and whoever knows the address of a webhook can write to its channel.
 */

import { asc, eq } from "drizzle-orm"

import type { Db, Executor } from "~/db/client.server"
import { notificationTarget, type NotificationTargetType } from "~/db/schema"
import { actorOf, type EventActor, recordEvent } from "~/events.server"

export interface NotificationTargetRecord {
  id: string
  type: NotificationTargetType
  label: string
  url: string
  createdAt: Date
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The notification targets, in the order in which they were registered. */
export async function listNotificationTargets(db: Executor): Promise<NotificationTargetRecord[]> {
  return db.select().from(notificationTarget).orderBy(asc(notificationTarget.createdAt), asc(notificationTarget.id))
}

/** Registers a notification target. `taken` when the address is one that a target has: it would get every notification twice. */
export async function createNotificationTarget(
  db: Db,
  actor: EventActor,
  input: { type: NotificationTargetType, label: string, url: string },
): Promise<"created" | "taken"> {
  return db.transaction(async (tx) => {
    const created = await tx
      .insert(notificationTarget)
      .values(input)
      .onConflictDoNothing({ target: notificationTarget.url })
      .returning({ id: notificationTarget.id })
    const [one] = created
    if (one === undefined) return "taken"
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "register-notification-target",
      subjectType: "notification-target",
      subjectId: one.id,
      detail: { label: input.label, type: input.type },
    })
    return "created"
  })
}

export async function deleteNotificationTarget(db: Db, actor: EventActor, id: string): Promise<"deleted" | "absent"> {
  if (!UUID.test(id)) return "absent"
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(notificationTarget)
      .where(eq(notificationTarget.id, id.toLowerCase()))
      .returning({ id: notificationTarget.id, label: notificationTarget.label, type: notificationTarget.type })
    const [one] = deleted
    if (one === undefined) return "absent"
    await recordEvent(tx, {
      actor: actorOf(actor),
      action: "delete-notification-target",
      subjectType: "notification-target",
      subjectId: one.id,
      detail: { label: one.label, type: one.type },
    })
    return "deleted"
  })
}
