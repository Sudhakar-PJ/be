import type { ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CustomField } from "@/lib/api/responses";

const NONE = "__none";

/**
 * One custom field's input, by its type: text, number or date input, a dropdown with
 * "None", or checkboxes for a multi-select. Controlled; shared by the create dialog and the
 * task detail form.
 */
export function CustomFieldControl({
  def,
  id,
  name,
  value,
  onChange,
  onBlur,
  inputRef,
  error,
  disabled = false,
}: {
  def: CustomField;
  id: string;
  name: string;
  value: string | string[] | undefined;
  onChange: (value: string | string[]) => void;
  onBlur?: () => void;
  inputRef?: (element: HTMLInputElement | null) => void;
  error: { message?: string } | undefined;
  disabled?: boolean;
}) {
  const invalid = !!error;
  const label: ReactNode = (
    <>
      {def.name}
      {!def.isRequired && <span className="font-normal text-muted-foreground"> (optional)</span>}
    </>
  );
  if (def.fieldType === "MULTI_SELECT") {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <FieldSet data-invalid={invalid || undefined}>
        <FieldLegend variant="label">{label}</FieldLegend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {(def.options ?? []).map((option) => (
            <Field key={option} orientation="horizontal" className="w-auto">
              <Checkbox
                id={`${id}-${option}`}
                checked={chosen.includes(option)}
                disabled={disabled}
                onCheckedChange={(checked) => {
                  onChange(
                    checked === true ? [...chosen, option] : chosen.filter((o) => o !== option),
                  );
                }}
              />
              <FieldLabel htmlFor={`${id}-${option}`} className="font-normal">
                {option}
              </FieldLabel>
            </Field>
          ))}
        </div>
        <FieldError errors={[error]} />
      </FieldSet>
    );
  }
  const text = typeof value === "string" ? value : "";
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {def.fieldType === "DROPDOWN" ? (
        <Select
          value={text || NONE}
          disabled={disabled}
          onValueChange={(next) => {
            onChange(next === NONE ? "" : next);
          }}
        >
          <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None</SelectItem>
            {/* A value no longer among the options still shows, until it's changed. */}
            {text && !(def.options ?? []).includes(text) && (
              <SelectItem value={text}>{text}</SelectItem>
            )}
            {(def.options ?? []).map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          name={name}
          ref={inputRef}
          onBlur={onBlur}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          type={def.fieldType === "NUMBER" ? "number" : def.fieldType === "DATE" ? "date" : "text"}
          {...(def.fieldType === "NUMBER" ? { inputMode: "decimal" as const, step: "any" } : {})}
          autoComplete="off"
          aria-invalid={invalid}
        />
      )}
      <FieldError errors={[error]} />
    </Field>
  );
}
