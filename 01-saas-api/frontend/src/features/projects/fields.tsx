import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { WorkspaceMember } from "@/lib/api/responses";

const NO_LEAD = "none";

export function LeadField({
  id,
  members,
  value,
  onChange,
  disabled,
  hint,
}: {
  id: string;
  members: WorkspaceMember[] | undefined;
  value: string | null;
  onChange: (leadId: string | null) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <Field data-disabled={disabled || undefined}>
      <FieldLabel htmlFor={id}>Lead</FieldLabel>
      <Select
        value={value ?? NO_LEAD}
        onValueChange={(next) => {
          onChange(next === NO_LEAD ? null : next);
        }}
        disabled={disabled || !members}
      >
        <SelectTrigger
          id={id}
          className="w-full"
          aria-describedby={hint ? `${id}-hint` : undefined}
        >
          <SelectValue placeholder="Loading members…" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_LEAD}>No lead</SelectItem>
          {members?.map((m) => (
            <SelectItem key={m.userId} value={m.userId}>
              {m.fullName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
    </Field>
  );
}

export function PrivateField({
  id,
  checked,
  onChange,
  disabled,
  hint,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <Field orientation="horizontal" data-disabled={disabled || undefined}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => {
          onChange(next === true);
        }}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>Private project</FieldLabel>
        <FieldDescription>
          {hint ?? "Only its members, its creator and workspace admins can see it and its tasks."}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}
