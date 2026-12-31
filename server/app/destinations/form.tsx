import { useState } from "react"
import { Form } from "react-router"

import type { DestinationType, PriceSource } from "~/db/schema"
import { AWS_STORAGE_CLASSES } from "~/prices/storage-classes"
import { MAX_LABEL } from "~/services/names"
import { Button, ButtonLink, Card, Choice, ChoiceGroup, Fact, Facts, type IconName, Mono, SectionHeading, TextArea, TextField } from "~/ui"

import { type DestinationErrors, type DestinationField, MAX_DESCRIPTION, MAX_DESTINATION_NAME, TYPE_LABEL } from "./names"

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
                  placeholder="例: nii-object"
                  hint="ホストの設定に書く名前です。英数字と . _ - を使えます。登録後は変更できません。"
                />
              )
            : (
                <div className="max-w-xl">
                  <Facts>
                    <Fact name="名前"><Mono>{fixed.name}</Mono></Fact>
                    <Fact name="種類">
                      {TYPE_LABEL[fixed.type]}
                    </Fact>
                  </Facts>
                </div>
              )}
          <TextField label="表示名" name="label" defaultValue={values.label} maxLength={MAX_LABEL} required error={error("label")} placeholder="例: NII オブジェクトストレージ" />
          {fixed === null && (
            <ChoiceGroup legend="種類" error={error("type")}>
              {TYPES.map((one) => (
                <Choice key={one} name="type" value={one} label={TYPE_LABEL[one]} checked={type === one} onChoose={() => { setType(one) }} />
              ))}
            </ChoiceGroup>
          )}
        </div>
      </Card>

      <Card>
        <SectionHeading>接続先</SectionHeading>
        <div className="mt-4 flex flex-col gap-5">
          {type === "s3" && (
            <>
              <TextField label="endpoint" name="endpoint" defaultValue={values.endpoint} required mono error={error("endpoint")} placeholder="https://s3.example.jp" />
              <TextField label="bucket" name="bucket" defaultValue={values.bucket} required mono width="short" error={error("bucket")} />
              <TextField label="prefix" name="prefix" defaultValue={values.prefix} mono optional error={error("prefix")} hint="この下に、サービスごとの directory を作ります。" />
              <TextField label="region" name="region" defaultValue={values.region} mono width="short" error={error("region")} optional placeholder="例: ap-northeast-1" />
              <TextField label="storage class" name="storageClass" defaultValue={values.storageClass} mono width="short" error={error("storageClass")} optional placeholder="例: STANDARD_IA" />
            </>
          )}
          {type === "remote" && (
            <>
              <TextField label="host" name="host" defaultValue={values.host} required mono width="short" error={error("host")} hint="~/.ssh/config の Host に書く名前です。" />
              <TextField label="path" name="path" defaultValue={values.path} required mono error={error("path")} hint="この下に、サービスごとの directory を作ります。" />
            </>
          )}
          {type === "local" && (
            <TextField label="path" name="path" defaultValue={values.path} required mono error={error("path")} hint="この下に、サービスごとの directory を作ります。" />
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
            optional
            placeholder="上限なし"
          />
          {type === "s3"
            ? (
                <ChoiceGroup legend="単価" error={error("priceSource")}>
                  <Choice name="priceSource" value="manual" label="手入力" checked={shownSource === "manual"} onChoose={() => { setSource("manual") }} />
                  <Choice
                    name="priceSource"
                    value="aws"
                    label="AWS の price list から取得"
                    sub={`対応する storage class: ${AWS_STORAGE_CLASSES.join("、")}`}
                    checked={shownSource === "aws"}
                    onChoose={() => { setSource("aws") }}
                  />
                </ChoiceGroup>
              )
            : <input type="hidden" name="priceSource" value="manual" />}
          {shownSource === "manual" && (
            <>
              <TextField label="保存単価 (円/TiB/月)" name="storagePrice" defaultValue={values.storagePrice ?? "0"} inputMode="decimal" required width="short" error={error("storagePrice")} />
              <TextField label="復元単価 (円/TiB)" name="restorePrice" defaultValue={values.restorePrice ?? "0"} inputMode="decimal" required width="short" error={error("restorePrice")} />
            </>
          )}
        </div>
      </Card>

      <Card>
        <SectionHeading>使い方</SectionHeading>
        <div className="mt-4">
          <TextArea
            label="担当者への説明"
            name="description"
            defaultValue={values.description}
            maxLength={MAX_DESCRIPTION}
            rows={6}
            error={error("description")}
            placeholder="例: 鍵の入手方法、向いているデータ、注意点"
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
