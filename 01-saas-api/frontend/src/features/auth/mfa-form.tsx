import { zodResolver } from "@hookform/resolvers/zod";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { FormRootError } from "@/components/forms/form-root-error";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Spinner } from "@/components/ui/spinner";
import type { ApiProblem } from "@/lib/api/problem";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useVerifyMfa } from "./api";
import { backupCodeSchema, totpSchema, type BackupCodeValues, type TotpValues } from "./schemas";

/**
 * Codes after which this challenge is spent: the only way on is the password again. The
 * message is shown above the sign-in form.
 */
const RESTART: Partial<Record<string, string>> = {
  MFA_TOKEN_EXPIRED: "Sign-in timed out. Enter your password again.",
  INVALID_MFA_TOKEN: "Sign-in timed out. Enter your password again.",
  MFA_TOKEN_USED: "That sign-in attempt was already used. Enter your password again.",
  MFA_TOKEN_LOCKED: "Too many incorrect codes. Enter your password again to get new attempts.",
};

function lockedMessage(problem: ApiProblem): string {
  const minutes =
    problem.retryAfterSeconds !== undefined ? Math.ceil(problem.retryAfterSeconds / 60) : 15;
  return `Too many incorrect codes for this account. Wait ${String(minutes)} minute${minutes === 1 ? "" : "s"}, then sign in again.`;
}

const SHARED = {
  MFA_UNAVAILABLE: {
    root: "Two-step verification isn't available right now. Try again in a moment; this attempt didn't count against you.",
  },
} as const;

const TOTP_MESSAGES: CodeMessages<TotpValues> = {
  ...SHARED,
  INVALID_MFA_CODE: {
    field: "totpCode",
    message: "That code didn't work. Enter the code your app shows now.",
  },
  MFA_CODE_REPLAYED: {
    field: "totpCode",
    message: "That code was already used. Wait for the next one, then enter it.",
  },
  MFA_CODE_REQUIRED: { field: "totpCode", message: "Enter the 6-digit code from your app." },
};

const BACKUP_MESSAGES: CodeMessages<BackupCodeValues> = {
  ...SHARED,
  INVALID_BACKUP_CODE: {
    field: "backupCode",
    message: "That backup code isn't valid or was already used. Each code works once.",
  },
  MFA_CODE_REQUIRED: { field: "backupCode", message: "Enter one of your backup codes." },
};

interface MfaFormProps {
  mfaToken: string;
  /** Back to the password step, with why (or null when the user chose to go back). */
  onRestart: (message: string | null) => void;
}

export function MfaForm({ mfaToken, onRestart }: MfaFormProps) {
  const [method, setMethod] = useState<"totp" | "backup">("totp");
  return method === "totp" ? (
    <TotpForm
      mfaToken={mfaToken}
      onRestart={onRestart}
      onSwitch={() => {
        setMethod("backup");
      }}
    />
  ) : (
    <BackupCodeForm
      mfaToken={mfaToken}
      onRestart={onRestart}
      onSwitch={() => {
        setMethod("totp");
      }}
    />
  );
}

interface MethodFormProps extends MfaFormProps {
  onSwitch: () => void;
}

function TotpForm({ mfaToken, onRestart, onSwitch }: MethodFormProps) {
  // Bumped after a wrong code: a fresh input, empty and focused on the first box.
  const [attempt, setAttempt] = useState(0);
  const form = useForm<TotpValues>({
    resolver: zodResolver(totpSchema),
    defaultValues: { totpCode: "" },
  });
  const verify = useVerifyMfa({
    onError: (error) => {
      const restart = RESTART[error.code];
      if (restart) {
        onRestart(restart);
        return;
      }
      if (error.code === "MFA_LOCKED") {
        form.setError("root.server", { type: "known", message: lockedMessage(error) });
        return;
      }
      // A wrong code: clear the boxes so the next code can be typed straight in.
      if (error.code === "INVALID_MFA_CODE" || error.code === "MFA_CODE_REPLAYED") {
        form.setValue("totpCode", "");
        setAttempt((n) => n + 1);
      }
      applyServerErrors(form, error, TOTP_MESSAGES);
    },
  });
  const busy = verify.isPending || verify.isSuccess;
  const submit = form.handleSubmit((values) => {
    verify.mutate({ mfaToken, code: { totpCode: values.totpCode } });
  });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void submit(event);
      }}
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="totpCode"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="mfa-totp">Authentication code</FieldLabel>
              <InputOTP
                key={attempt}
                id="mfa-totp"
                maxLength={6}
                pattern={REGEXP_ONLY_DIGITS}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                ref={field.ref}
                name={field.name}
                disabled={busy}
                aria-invalid={fieldState.invalid}
                aria-describedby="mfa-totp-help"
                // Six digits in: no need to reach for the button.
                onComplete={() => void submit()}
              >
                <InputOTPGroup>
                  {[0, 1, 2, 3, 4, 5].map((index) => (
                    <InputOTPSlot key={index} index={index} aria-invalid={fieldState.invalid} />
                  ))}
                </InputOTPGroup>
              </InputOTP>
              <FieldDescription id="mfa-totp-help">
                The 6-digit code from your authenticator app.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={verify.error} />
      <div className="flex flex-col gap-2">
        <Button type="submit" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          Verify
        </Button>
        <MfaAlternatives
          onSwitch={onSwitch}
          switchLabel="Use a backup code"
          onRestart={onRestart}
        />
      </div>
    </form>
  );
}

function BackupCodeForm({ mfaToken, onRestart, onSwitch }: MethodFormProps) {
  const form = useForm<BackupCodeValues>({
    resolver: zodResolver(backupCodeSchema),
    defaultValues: { backupCode: "" },
  });
  const verify = useVerifyMfa({
    onError: (error) => {
      const restart = RESTART[error.code];
      if (restart) {
        onRestart(restart);
        return;
      }
      if (error.code === "MFA_LOCKED") {
        form.setError("root.server", { type: "known", message: lockedMessage(error) });
        return;
      }
      applyServerErrors(form, error, BACKUP_MESSAGES);
    },
  });
  const busy = verify.isPending || verify.isSuccess;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          verify.mutate({ mfaToken, code: { backupCode: values.backupCode } });
        })(event);
      }}
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="backupCode"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="mfa-backup">Backup code</FieldLabel>
              <Input
                {...field}
                id="mfa-backup"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                autoFocus
                placeholder="a1b2-c3d4-e5f6…"
                className="font-mono"
                aria-invalid={fieldState.invalid}
                aria-describedby="mfa-backup-help"
              />
              <FieldDescription id="mfa-backup-help">
                One of the codes you saved when you turned on two-step verification. Each code works
                once.
              </FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={verify.error} />
      <div className="flex flex-col gap-2">
        <Button type="submit" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          Verify
        </Button>
        <MfaAlternatives
          onSwitch={onSwitch}
          switchLabel="Use your authenticator app"
          onRestart={onRestart}
        />
      </div>
    </form>
  );
}

function MfaAlternatives({
  onSwitch,
  switchLabel,
  onRestart,
}: {
  onSwitch: () => void;
  switchLabel: string;
  onRestart: (message: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4">
      <Button type="button" variant="link" className="px-0" onClick={onSwitch}>
        {switchLabel}
      </Button>
      <Button
        type="button"
        variant="link"
        className="px-0 text-muted-foreground"
        onClick={() => {
          onRestart(null);
        }}
      >
        Back to sign in
      </Button>
    </div>
  );
}
