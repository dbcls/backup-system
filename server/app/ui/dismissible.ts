import { type RefObject, useEffect, useRef } from "react"
import { useLocation } from "react-router"

/**
 * Closes an open `<details>` when the reader presses Escape, presses outside
 * it, or goes to another screen. Without this, the panel closes only at a
 * second press of its control.
 */
export function useDismissible(): RefObject<HTMLDetailsElement | null> {
  const box = useRef<HTMLDetailsElement>(null)
  const { key } = useLocation()

  useEffect(() => {
    const element = box.current
    if (element?.open !== true) return
    const held = document.activeElement !== null && element.contains(document.activeElement)
    element.open = false
    // What had the focus is hidden now: the control that opened the panel gets it.
    if (held) element.querySelector("summary")?.focus({ preventScroll: true })
  }, [key])

  useEffect(() => {
    const onPress = (event: PointerEvent) => {
      const element = box.current
      if (element?.open !== true) return
      if (event.target instanceof Node && element.contains(event.target)) return
      element.open = false
    }
    const onKey = (event: KeyboardEvent) => {
      const element = box.current
      if (element?.open !== true || event.key !== "Escape") return
      element.open = false
      element.querySelector("summary")?.focus()
    }
    document.addEventListener("pointerdown", onPress)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onPress)
      document.removeEventListener("keydown", onKey)
    }
  }, [])

  return box
}
