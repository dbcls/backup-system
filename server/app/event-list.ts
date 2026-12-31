/**
 * The record of the operations, as its address asks for it, and what the
 * screen calls each operation. The functions are pure, and the screen and the
 * server both use them.
 */

import type { EventAction } from "~/db/schema"

export const ACTION_LABEL: Record<EventAction, string> = {
  "grant-admin": "管理者を追加",
  "revoke-admin": "管理者を削除",
  "register-service": "サービスを登録",
  "add-owner": "担当者を追加",
  "remove-owner": "担当者を削除",
  "reissue-token": "token を再発行",
  "register-destination": "保存先を登録",
  "update-destination": "保存先を変更",
  "close-destination": "保存先の新規選択を停止",
  "reopen-destination": "保存先の新規選択を再開",
  "delete-destination": "保存先を削除",
  "register-notification-target": "通知先を登録",
  "delete-notification-target": "通知先を削除",
  "end-service": "サービスを終了",
  "reopen-service": "サービスの終了を取り消し",
}

export const EVENT_LIST_SIZES = [20, 50, 100] as const

export type EventListSize = typeof EVENT_LIST_SIZES[number]

export const DEFAULT_EVENT_LIST_SIZE: EventListSize = 20

export interface EventListQuery {
  /** Empty for the operations of every kind. */
  actions: EventAction[]
  size: EventListSize
  /** From 1. */
  page: number
}

/** The kinds of operation, in the order that the screen offers them. */
export const LISTED_ACTIONS = Object.keys(ACTION_LABEL) as EventAction[]

/** What an address asks for. A value that means nothing is read as the plain one. */
export function eventListQueryOf(params: URLSearchParams): EventListQuery {
  const actions = new Set(params.getAll("action"))
  const page = params.get("page") ?? ""
  return {
    actions: LISTED_ACTIONS.filter((action) => actions.has(action)),
    size: EVENT_LIST_SIZES.find((size) => String(size) === params.get("size")) ?? DEFAULT_EVENT_LIST_SIZE,
    page: /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1,
  }
}

export const EVENT_LIST_PATH = "/admins/events"

/** The address of the records that a query asks for. */
export function eventListPath(query: EventListQuery): string {
  const fields: [string, string][] = [
    ...query.actions.map((one): [string, string] => ["action", one]),
    ...(query.size === DEFAULT_EVENT_LIST_SIZE ? [] : [["size", String(query.size)] satisfies [string, string]]),
    ...(query.page === 1 ? [] : [["page", String(query.page)] satisfies [string, string]]),
  ]
  return fields.length === 0 ? EVENT_LIST_PATH : `${EVENT_LIST_PATH}?${new URLSearchParams(fields).toString()}`
}
