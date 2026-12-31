import { useState } from "react"
import { useNavigate, useNavigation } from "react-router"

interface ListedAt<Q> {
  /** The address of the screen of the list, without its query. */
  screen: string
  pathOf: (query: Q) => string
  queryOf: (params: URLSearchParams) => Q
}

export interface Asked<Q> {
  /** What the reader asked for last, before the list has come. Every control is drawn from it, and leads on from it. */
  shown: Q
  ask: (next: Q) => void
  /** The list that was asked for is on its way. */
  busy: boolean
}

/**
 * What the controls of a list show, and the way to ask for something else.
 *
 * The controls show what the reader just asked for, with a box or with a
 * link, and not what the list on the screen was asked with. So two of them
 * that are pressed one after the other are both in the address.
 */
export function useAsked<Q>(listed: Q, { screen, pathOf, queryOf }: ListedAt<Q>): Asked<Q> {
  const navigate = useNavigate()
  const { location } = useNavigation()
  const pending = location?.pathname === screen ? location : null
  // The router names the address that it goes to only after the press. Until then, the press itself is kept.
  const [pressed, setPressed] = useState<{ query: Q } | null>(null)
  const [going, setGoing] = useState(pending?.key)
  if (going !== pending?.key) {
    setGoing(pending?.key)
    setPressed(null)
  }
  return {
    shown: pressed?.query ?? (pending === null ? listed : queryOf(new URLSearchParams(pending.search))),
    ask: (query) => {
      setPressed({ query })
      void navigate(pathOf(query), { preventScrollReset: true })
    },
    busy: pending !== null,
  }
}

/** The values with the one added, or without it when it is there. */
export function toggled<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((one) => one !== value) : [...values, value]
}
