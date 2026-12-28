/**
 * The guard that every screen of one service starts with.
 *
 * Each loader and each action of the screens calls it for itself: the loaders
 * of a screen and of the frame around it run side by side, and a browser can
 * ask for one of them alone.
 */

import { type Actor, requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"

import { findService, type ServiceRecord } from "./services.server"

export interface ServiceAccess {
  actor: Actor
  service: ServiceRecord
}

/**
 * The service, for somebody who may see it: an administrator or an owner. To
 * anybody else the address responds as an address of no service does.
 */
export async function seenService(request: Request, id: string | undefined): Promise<ServiceAccess> {
  const actor = await requireActor(request)
  const service = id === undefined ? null : await findService(getDb(), actor, id)
  if (service === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  return { actor, service }
}

/** The service, for an owner. An administrator who is not an owner reads the service and changes nothing. */
export async function ownedService(request: Request, id: string | undefined): Promise<ServiceAccess> {
  const access = await seenService(request, id)
  if (!access.service.mine) throw new Response(null, { status: 403, statusText: "Forbidden" })
  return access
}
