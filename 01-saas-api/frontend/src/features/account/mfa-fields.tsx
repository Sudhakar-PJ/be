import { REGEXP_ONLY_DIGITS } from "input-otp";
import { Controller, type Control, type FieldValues, type Path } from "react-hook-form";

import { PasswordInput } from "@/components/forms/password-input";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";

export function PasswordField<T extends FieldValues>({
  control,
  name,
  id,
}: {
  control: Control<T>;
  name: Path<T>;
  id: string;
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined}>
          <FieldLabel htmlFor={id}>Your password</FieldLabel>
          <PasswordInput
            {...field}
            id={id}
            autoComplete="current-password"
            aria-invalid={fieldState.invalid}
          />
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}

/** Six boxes for a code from the authenticator app. */
export function CodeField<T extends FieldValues>({
  control,
  name,
  id,
  attempt,
  disabled,
  onComplete,
}: {
  control: Control<T>;
  name: Path<T>;
  id: string;
  /** Bumped after a wrong code: fresh, empty boxes. */
  attempt: number;
  disabled: boolean;
  onComplete?: () => void;
}) {
  return (
    <Controller
      name={name}
      control={control}
      render={({ field, fieldState }) => (
        <Field data-invalid={fieldState.invalid || undefined}>
          <FieldLabel htmlFor={id}>Code from the app</FieldLabel>
          <InputOTP
            key={attempt}
            id={id}
            maxLength={6}
            pattern={REGEXP_ONLY_DIGITS}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            ref={field.ref}
            name={field.name}
            disabled={disabled}
            aria-invalid={fieldState.invalid}
            aria-describedby={`${id}-help`}
            {...(onComplete ? { onComplete } : {})}
          >
            <InputOTPGroup>
              {[0, 1, 2, 3, 4, 5].map((index) => (
                <InputOTPSlot key={index} index={index} aria-invalid={fieldState.invalid} />
              ))}
            </InputOTPGroup>
          </InputOTP>
          <FieldDescription id={`${id}-help`}>
            The 6-digit code your authenticator app shows for Docket.
          </FieldDescription>
          <FieldError errors={[fieldState.error]} />
        </Field>
      )}
    />
  );
}
