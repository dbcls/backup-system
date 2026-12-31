import { type ReactNode, useRef } from "react"
import { Form } from "react-router"

import { Button, type ButtonKind, type ButtonSize } from "./button"
import { Dialog, DialogButtons } from "./dialog"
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
 * The first button in the dialog is the one that changes nothing, so that is
 * where the focus starts.
 */
export function ConfirmButton({ label, icon, kind = "danger", size = "sm", title, confirm, fields, children }: ConfirmButtonProps) {
  const dialog = useRef<HTMLDialogElement>(null)

  return (
    <>
      <Button type="button" icon={icon} kind={kind} size={size} onClick={() => dialog.current?.showModal()}>{label}</Button>
      <Dialog dialog={dialog} title={title}>
        <Form method="post" className="flex flex-col gap-4" onSubmit={() => dialog.current?.close()}>
          {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          <div className="text-fs-body-sm leading-relaxed font-normal text-ink-mid">{children}</div>
          <DialogButtons>
            <Button type="button" icon="close" size="md" onClick={() => dialog.current?.close()}>キャンセル</Button>
            <Button type="submit" icon={icon} size="md" kind="danger">{confirm}</Button>
          </DialogButtons>
        </Form>
      </Dialog>
    </>
  )
}
