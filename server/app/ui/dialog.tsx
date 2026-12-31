import { type ReactNode, type RefObject, useId, useRef } from "react"

interface DialogProps {
  /** Opens with `showModal()` and closes with `close()`. */
  dialog: RefObject<HTMLDialogElement | null>
  title: string
  children: ReactNode
}

/**
 * A question or a short form over the screen.
 *
 * It is the `dialog` element of the browser, opened as a modal one: the
 * browser keeps the focus inside it, closes it on Escape, and gives the focus
 * back to the button that opened it.
 */
export function Dialog({ dialog, title, children }: DialogProps) {
  const titleId = useId()
  const outside = useRef(false)
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className="m-auto w-full max-w-md rounded-card border border-border-soft bg-surface p-0 text-left text-ink shadow-modal backdrop:bg-ink/35"
      // A press on the backdrop lands on the dialog itself, and a press inside lands on its content.
      // A press that starts inside and ends outside, such as the selection of a text, is no press on the backdrop.
      // The dialog closes at the end of the press: a touch would otherwise go on to what is under it.
      onPointerDown={(event) => {
        outside.current = event.target === dialog.current
      }}
      onClick={(event) => {
        if (outside.current && event.target === dialog.current) dialog.current.close()
      }}
    >
      <div className="flex flex-col gap-4 p-6 whitespace-normal">
        <h2 id={titleId} className="text-fs-h2 leading-tight font-bold text-ink">{title}</h2>
        {children}
      </div>
    </dialog>
  )
}

/** The buttons at the foot of a dialog. The one that changes nothing comes first. */
export function DialogButtons({ children }: { children: ReactNode }) {
  return <div className="mt-1 flex justify-end gap-2">{children}</div>
}
