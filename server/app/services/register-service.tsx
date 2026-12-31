import { useRef, useState } from "react"
import { Form, useLocation, useNavigation } from "react-router"

import { Button, Check, Dialog, DialogButtons, TextField } from "~/ui"

import { MAX_LABEL } from "./names"

interface RegisterServiceProps {
  /** Why the typed name was refused. A new object for every answer. */
  refused: { message: string } | null
}

/** The button that opens the dialog in which a service is registered. The action of the list of services takes the form. */
export function RegisterService({ refused }: RegisterServiceProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const sending = useNavigation().formMethod === "POST"
  // The address keeps what the list is asked with.
  const { search } = useLocation()
  const asked = new URLSearchParams(search)
  asked.delete("index")
  // A dialog that is opened again starts without the answer to what was typed before.
  const [before, setBefore] = useState<RegisterServiceProps["refused"]>(null)
  const open = () => {
    setBefore(refused)
    dialog.current?.showModal()
  }

  return (
    <>
      <Button type="button" kind="primary" size="md" icon="plus" onClick={open}>サービスを登録</Button>
      <Dialog dialog={dialog} title="サービスを登録">
        <Form method="post" action={asked.size === 0 ? "/?index" : `/?index&${asked.toString()}`} className="flex flex-col gap-4.5 text-left">
          <TextField label="サービス名" name="label" placeholder="例: humandbs-production" maxLength={MAX_LABEL} autoComplete="off" required error={refused === before ? null : refused?.message ?? null} />
          <Check name="backup" value="no" label="backup が要らないサービスとして登録" sub="元データから作り直せるサービスなど" />
          <DialogButtons>
            <Button type="button" size="md" icon="close" onClick={() => dialog.current?.close()}>キャンセル</Button>
            <Button kind="primary" size="md" icon="plus" disabled={sending}>登録</Button>
          </DialogButtons>
        </Form>
      </Dialog>
    </>
  )
}
