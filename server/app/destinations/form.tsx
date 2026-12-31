import { useState } from "react"
import { Form } from "react-router"

import type { DestinationType, PriceSource } from "~/db/schema"
import { AWS_STORAGE_CLASSES } from "~/prices/storage-classes"
import { MAX_LABEL } from "~/services/names"
import { Button, ButtonLink, Card, Choice, ChoiceGroup, Fact, Facts, type IconName, Lead, Mono, SectionHeading, TextArea, TextField } from "~/ui"

import { type DestinationErrors, type DestinationField, MAX_CAPACITY_TIB, MAX_DESCRIPTION, MAX_DESTINATION_NAME, TYPE_LABEL } from "./names"

/** What the boxes of the form start with: the text of each field, as the form sends it. */
export type DestinationFormValues = Partial<Record<DestinationField, string>>

interface DestinationFormProps {
  /** The name and the type of a destination that exists. Neither can change, so neither is a box. */
  fixed: { name: string, type: DestinationType } | null
  values: DestinationFormValues
  errors: DestinationErrors
  /** The button that sends the form. */
  submit: { text: string, icon: IconName }
  /** Where the reader goes without sending the form. */
  cancelTo: string
}

const TYPES: DestinationType[] = ["s3", "remote", "local"]

/**
 * The form of a destination, for registering one and for changing one.
 *
 * **Only the fields of the chosen type are in the form**, so a value typed
 * for another type is not sent. The server reads only the fields of the type
 * in any case (`parseDestinationForm`).
 */
export function DestinationForm({ fixed, values, errors, submit, cancelTo }: DestinationFormProps) {
  const [type, setType] = useState<DestinationType | "">(fixed?.type ?? (values.type as DestinationType | undefined) ?? "s3")
  const [source, setSource] = useState<PriceSource>(values.priceSource === "aws" ? "aws" : "manual")
  const error = (field: DestinationField) => errors[field] ?? null
  // The prices of AWS are for a destination of the type s3 only.
  const shownSource = type === "s3" ? source : "manual"

  return (
    <Form method="post" className="flex flex-col gap-4">
      <Card>
        <SectionHeading>名前と種類</SectionHeading>
        <div className="mt-4 flex flex-col gap-5">
          {fixed === null
            ? (
                <TextField
                  label="名前"
                  name="name"
                  defaultValue={values.name}
                  maxLength={MAX_DESTINATION_NAME}
                  required
                  mono
                  error={error("name")}
                  hint={`実行の設定の destination.name に書く値です。英数字と「.」「_」「-」で、${MAX_DESTINATION_NAME} 文字までです。登録の後は変えられません。`}
                />
              )
            : (
                <div className="max-w-xl">
                  <Facts>
                    <Fact name="名前"><Mono>{fixed.name}</Mono></Fact>
                    <Fact name="種類">
                      {TYPE_LABEL[fixed.type]}
                      {" ("}
                      <Mono>{fixed.type}</Mono>
                      )
                    </Fact>
                  </Facts>
                  <p className="mt-2 text-fs-label text-ink-soft">名前と種類は、登録の後は変えられません。</p>
                </div>
              )}
          <TextField label="表示の名前" name="label" defaultValue={values.label} maxLength={MAX_LABEL} required error={error("label")} hint="画面に表示する名前です。後から変えられます。" />
          {fixed === null && (
            <ChoiceGroup legend="種類" error={error("type")}>
              {TYPES.map((one) => (
                <Choice key={one} name="type" value={one} label={TYPE_LABEL[one]} sub={one} checked={type === one} onChoose={() => { setType(one) }} />
              ))}
            </ChoiceGroup>
          )}
        </div>
      </Card>

      <Card>
        <SectionHeading>接続先</SectionHeading>
        <div className="mt-2">
          <Lead>実行の設定の destination に書く値です。サービスの置き場は、Zuke server が、サービスの id で決めます。</Lead>
        </div>
        <div className="mt-4 flex flex-col gap-5">
          {type === "s3" && (
            <>
              <TextField label="endpoint" name="endpoint" defaultValue={values.endpoint} required mono error={error("endpoint")} hint="https://<host> か https://<host>:<port> の形で入力します。" />
              <TextField label="bucket" name="bucket" defaultValue={values.bucket} required mono width="short" error={error("bucket")} />
              <TextField label="prefix" name="prefix" defaultValue={values.prefix} mono error={error("prefix")} hint="省略できます。サービスの置き場は、prefix の下の、サービスの id です。" />
              <TextField label="region" name="region" defaultValue={values.region} mono width="short" error={error("region")} hint="省略できます。AWS では ap-northeast-1 のように入力します。" />
              <TextField label="storage class" name="storageClass" defaultValue={values.storageClass} mono width="short" error={error("storageClass")} hint="省略できます。AWS では STANDARD_IA のように入力します。" />
            </>
          )}
          {type === "remote" && (
            <>
              <TextField label="host" name="host" defaultValue={values.host} required mono width="short" error={error("host")} hint="担当者が、ホストの ssh の設定のファイルに書く名前です。" />
              <TextField label="path" name="path" defaultValue={values.path} required mono error={error("path")} hint="相手のホストの directory です。サービスの置き場は、path の下の、サービスの id です。" />
            </>
          )}
          {type === "local" && (
            <TextField label="path" name="path" defaultValue={values.path} required mono error={error("path")} hint="ホストに mount されたパスです。サービスの置き場は、path の下の、サービスの id です。" />
          )}
        </div>
      </Card>

      <Card>
        <SectionHeading>容量と単価</SectionHeading>
        <div className="mt-4 flex flex-col gap-5">
          <TextField
            label="容量 (TiB)"
            name="capacity"
            defaultValue={values.capacity}
            inputMode="decimal"
            width="short"
            error={error("capacity")}
            hint={`上限が無い保存先では、空にします。${MAX_CAPACITY_TIB.toLocaleString("ja-JP")} TiB まで入力できます。`}
          />
          <ChoiceGroup legend="単価の決め方" error={error("priceSource")}>
            <Choice name="priceSource" value="manual" label="単価を入力する" sub="費用がかからない保存先では、0 を入力します。" checked={shownSource === "manual"} onChoose={() => { setSource("manual") }} />
            {type === "s3" && (
              <Choice
                name="priceSource"
                value="aws"
                label="AWS の price list から取得する"
                sub={`region と storage class から、Zuke server が単価を決めます。storage class は、${AWS_STORAGE_CLASSES.join("、")} のどれかです。`}
                checked={shownSource === "aws"}
                onChoose={() => { setSource("aws") }}
              />
            )}
          </ChoiceGroup>
          {shownSource === "manual" && (
            <>
              <TextField label="保存の単価 (円/TiB/月)" name="storagePrice" defaultValue={values.storagePrice ?? "0"} inputMode="decimal" required width="short" error={error("storagePrice")} hint="1 TiB を 1 か月置く費用です。" />
              <TextField label="戻すときの単価 (円/TiB)" name="restorePrice" defaultValue={values.restorePrice ?? "0"} inputMode="decimal" required width="short" error={error("restorePrice")} hint="1 TiB を取り出す費用です。" />
            </>
          )}
        </div>
      </Card>

      <Card>
        <SectionHeading>使い方の説明</SectionHeading>
        <div className="mt-4">
          <TextArea
            label="担当者に表示する説明"
            name="description"
            defaultValue={values.description}
            maxLength={MAX_DESCRIPTION}
            rows={6}
            error={error("description")}
            hint="鍵の頼み方、向いているデータ、注意することを書きます。保存先の詳細に、書いたまま表示します。"
          />
        </div>
        <div className="mt-6 flex items-center gap-2">
          <Button kind="primary" size="md" icon={submit.icon}>{submit.text}</Button>
          <ButtonLink to={cancelTo} size="md" icon="close">キャンセル</ButtonLink>
        </div>
      </Card>
    </Form>
  )
}
