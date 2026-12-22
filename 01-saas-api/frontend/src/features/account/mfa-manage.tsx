import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import type { UserProfile } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useDisableTotp, useGenerateBackupCodes } from "./api";
import { BackupCodes } from "./backup-codes";
import { CodeField, PasswordField } from "./mfa-fields";
import { CODE_MESSAGES, codeField, passwordField } from "./mfa-schemas";
import { SignInAgain } from "./sign-in-again";

const RETURN_TO = "/account/security";

const passwordSchema = z.object({ currentPassword: passwordField });
const ssoSchema = z.object({ currentPassword: z.string() });
type PasswordValues = z.infer<typeof passwordSchema>;

const REGENERATE_MESSAGES: CodeMessages<PasswordValues> = {
  INVALID_CREDENTIALS: { field: "currentPassword", message: "That isn't your password" },
  MFA_NOT_ENABLED: { root: "Two-step verification is off, so there are no backup codes to make." },
};

/**
 * New backup codes: the old ones stop working. Mounted while open; the codes live only in
 * its state and go when it closes.
 */
export function RegenerateCodesDialog({
  me,
  onClose,
  onCloseAutoFocus,
}: {
  me: UserProfile;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const form = useForm<PasswordValues>({
    resolver: zodResolver(me.hasPassword ? passwordSchema : ssoSchema),
    defaultValues: { currentPassword: "" },
  });
  const generate = useGenerateBackupCodes(setCodes, {
    onError: (problem) => {
      if (problem.code !== "REAUTH_REQUIRED") applyServerErrors(form, problem, REGENERATE_MESSAGES);
    },
  });
  const submit = form.handleSubmit(({ currentPassword }) => {
    generate.mutate(me.hasPassword ? { currentPassword } : {});
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !codes && !generate.isPending) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!codes}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (codes) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (codes) event.preventDefault();
        }}
        className="sm:max-w-lg"
      >
        {codes ? (
          <BackupCodes codes={codes} onDone={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Get new backup codes?</DialogTitle>
              <DialogDescription>
                Your current backup codes stop working, used or not. Save the new ones straight
                away.
              </DialogDescription>
            </DialogHeader>
            {generate.error?.code === "REAUTH_REQUIRED" ? (
              <SignInAgain action="get new backup codes" returnTo={RETURN_TO} />
            ) : (
              <form
                noValidate
                onSubmit={(event) => {
                  void submit(event);
                }}
                className="flex flex-col gap-4"
              >
                {me.hasPassword && (
                  <FieldGroup>
                    <input type="email" value={me.email} autoComplete="username" readOnly hidden />
                    <PasswordField
                      control={form.control}
                      name="currentPassword"
                      id="codes-password"
                    />
                  </FieldGroup>
                )}
                <FormRootError
                  error={form.formState.errors.root?.server}
                  problem={generate.error}
                />
                <DialogFooter>
                  <Button type="submit" pending={generate.isPending}>
                    {generate.isPending && <Spinner data-icon="inline-start" />}
                    Get new codes
                  </Button>
                </DialogFooter>
              </form>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const disableSchema = z.object({ password: passwordField, code: codeField });
// Single sign-on accounts have no password: a recent sign-in counts instead.
const ssoDisableSchema = z.object({ password: z.string(), code: codeField });
type DisableValues = z.infer<typeof disableSchema>;

const DISABLE_MESSAGES: CodeMessages<DisableValues> = {
  INVALID_CREDENTIALS: { field: "password", message: "That isn't your password" },
  INVALID_MFA_CODE: { field: "code", message: CODE_MESSAGES.INVALID_MFA_CODE },
  MFA_CODE_REPLAYED: { field: "code", message: CODE_MESSAGES.MFA_CODE_REPLAYED },
  MFA_NOT_ENABLED: { root: "Two-step verification is already off." },
};

/**
 * Turning it off takes a code from the app, and the password. Accounts without a password
 * (single sign-on) send only the code; if their sign-in is too old the API says
 * REAUTH_REQUIRED and they sign in again first.
 */
export function DisableMfaDialog({
  me,
  onClose,
  onCloseAutoFocus,
}: {
  me: UserProfile;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const form = useForm<DisableValues>({
    resolver: zodResolver(me.hasPassword ? disableSchema : ssoDisableSchema),
    defaultValues: { password: "", code: "" },
  });
  const disable = useDisableTotp({
    onSuccess: () => {
      showToast((toast) => toast.success("Two-step verification turned off"));
      onClose();
    },
    onError: (problem) => {
      if (problem.code === "REAUTH_REQUIRED") return;
      if (problem.code === "INVALID_MFA_CODE" || problem.code === "MFA_CODE_REPLAYED") {
        form.setValue("code", "");
        setAttempt((n) => n + 1);
      }
      applyServerErrors(form, problem, DISABLE_MESSAGES);
    },
  });
  const submit = form.handleSubmit(({ password, code }) => {
    disable.mutate(me.hasPassword ? { password, code } : { code });
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !disable.isPending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Turn off two-step verification?</DialogTitle>
          <DialogDescription>
            {me.hasPassword
              ? "Signing in will only need your password. Your backup codes stop working."
              : "Signing in won't ask for a code any more. Your backup codes stop working."}
          </DialogDescription>
        </DialogHeader>
        {disable.error?.code === "REAUTH_REQUIRED" ? (
          <SignInAgain action="turn off two-step verification" returnTo={RETURN_TO} />
        ) : (
          <form
            noValidate
            onSubmit={(event) => {
              void submit(event);
            }}
            className="flex flex-col gap-4"
          >
            <FieldGroup>
              {me.hasPassword && (
                <>
                  <input type="email" value={me.email} autoComplete="username" readOnly hidden />
                  <PasswordField control={form.control} name="password" id="mfa-off-password" />
                </>
              )}
              <CodeField
                control={form.control}
                name="code"
                id="mfa-off-code"
                attempt={attempt}
                disabled={disable.isSuccess}
              />
            </FieldGroup>
            <FormRootError error={form.formState.errors.root?.server} problem={disable.error} />
            <DialogFooter>
              <Button type="submit" variant="destructive" pending={disable.isPending}>
                {disable.isPending && <Spinner data-icon="inline-start" />}
                Turn off
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
