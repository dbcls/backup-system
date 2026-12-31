import { type ReactNode, useId, useRef } from "react"
import { Form } from "react-router"

import { Button, type ButtonKind, type ButtonSize } from "./button"
import type { IconName } from "./icons"

interface ConfirmButtonProps {
  /** The text of the button that opens the dialog. */
  label: string
  /** The glyph of the operation, on both of its buttons. */
  icon: IconName
  kind?: ButtonKind
  size?: ButtonSize
  /** The question that the dialog asks. */
  title: string
  /** The text of the button that goes on with the operation. */
  confirm: string
  /** The fields that the form sends when the reader goes on. */
  fields: Record<string, string>
  /** What the operation does, and what it cannot undo. */
  children: ReactNode
}

/**
 * A button for an operation that takes something away. It opens a dialog that
 * says what will happen, and the operation is sent only from the dialog.
 *
 * The dialog is the `dialog` element of the browser, opened as a modal one:
 * the browser keeps the focus inside it, closes it on Escape, and gives the
 * focus back to the button. The first button in it is the one that changes
 * nothing, so that is where the focus starts.
 */
export function ConfirmButton({ label, icon, kind = "danger", size = "sm", title, confirm, fields, children }: ConfirmButtonProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  return (
    <>
      <Button type="button" icon={icon} kind={kind} size={size} onClick={() => dialog.current?.showModal()}>{label}</Button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="m-auto w-full max-w-md rounded-card border border-border-soft bg-surface p-0 text-left text-ink shadow-modal backdrop:bg-ink/35"
        // A click on the backdrop lands on the dialog itself, and a click inside lands on its content.
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current.close()
        }}
      >
        <Form method="post" className="flex flex-col gap-4 p-6 whitespace-normal" onSubmit={() => dialog.current?.close()}>
          {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          <h2 id={titleId} className="text-fs-h2 leading-tight font-bold text-ink">{title}</h2>
          <div className="text-fs-body-sm leading-relaxed font-normal text-ink-mid">{children}</div>
          <div className="flex justify-end gap-2">
            <Button type="button" icon="close" size="md" onClick={() => dialog.current?.close()}>キャンセル</Button>
            <Button type="submit" icon={icon} size="md" kind="danger">{confirm}</Button>
          </div>
        </Form>
      </dialog>
    </>
  )
}
