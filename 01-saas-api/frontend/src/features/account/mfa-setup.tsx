import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { problemSentence, showToast } from "@/components/states/notify-problem";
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
import type { ApiProblem } from "@/lib/api/problem";
import type { UserProfile } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useGenerateBackupCodes, useSetupTotp, type TotpSecret } from "./api";
import { BackupCodes } from "./backup-codes";
import { PasswordField } from "./mfa-fields";
import { passwordField } from "./mfa-schemas";
import { Scan } from "./mfa-scan";
import { SignInAgain } from "./sign-in-again";

const RETURN_TO = "/account/security";

/**
 * Turning two-step verification on, in one dialog: password, then the key for the app and a
 * code from it, then backup codes (shown once). The password, key and codes live only in
 * this component's state: it is mounted while the dialog is open and gone when it closes.
 */
export function MfaSetupDialog({
  me,
  onClose,
  onCloseAutoFocus,
}: {
  me: UserProfile;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  // Kept for the three requests that each want it again.
  const [password, setPassword] = useState<string | undefined>(undefined);
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [enabled, setEnabled] = useState(false);
  const generate = useGenerateBackupCodes(setCodes, {
    onError: () => {
      // Shown in the dialog.
    },
  });
  const makeCodes = () => {
    generate.mutate(password === undefined ? {} : { currentPassword: password });
  };
  // From the moment it's on, the dialog closes only through the backup codes' "Done" (or
  // "Close" when they couldn't be made).
  const locked = enabled && !generate.isError;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!enabled}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (locked) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (enabled) event.preventDefault();
        }}
        className="sm:max-w-lg"
      >
        {!secret ? (
          <Start
            me={me}
            onReady={(next, currentPassword) => {
              setPassword(currentPassword);
              setSecret(next);
            }}
          />
        ) : !enabled ? (
          <Scan
            secret={secret}
            password={password}
            onEnabled={() => {
              setEnabled(true);
              showToast((toast) => toast.success("Two-step verification turned on"));
              makeCodes();
            }}
            onRestart={() => {
              setSecret(null);
            }}
          />
        ) : codes ? (
          <BackupCodes codes={codes} onDone={onClose} />
        ) : generate.isError ? (
          <CodesFailed problem={generate.error} onRetry={makeCodes} onClose={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Two-step verification is on</DialogTitle>
              <DialogDescription>Making your backup codes…</DialogDescription>
            </DialogHeader>
            <Spinner />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const startSchema = z.object({ currentPassword: passwordField });
// Single sign-on accounts have no password to give.
const ssoStartSchema = z.object({ currentPassword: z.string() });
type StartValues = z.infer<typeof startSchema>;

const START_MESSAGES: CodeMessages<StartValues> = {
  INVALID_CREDENTIALS: { field: "currentPassword", message: "That isn't your password" },
  MFA_ALREADY_ENABLED: { root: "Two-step verification is already on. Reload the page." },
};

function Start({
  me,
  onReady,
}: {
  me: UserProfile;
  onReady: (secret: TotpSecret, currentPassword: string | undefined) => void;
}) {
  const form = useForm<StartValues>({
    resolver: zodResolver(me.hasPassword ? startSchema : ssoStartSchema),
    defaultValues: { currentPassword: "" },
  });
  const setup = useSetupTotp(
    (secret, sent) => {
      onReady(secret, sent.currentPassword);
    },
    {
      onError: (problem) => {
        if (problem.code !== "REAUTH_REQUIRED") applyServerErrors(form, problem, START_MESSAGES);
      },
    },
  );
  const submit = form.handleSubmit(({ currentPassword }) => {
    setup.mutate(me.hasPassword ? { currentPassword } : {});
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Turn on two-step verification</DialogTitle>
        <DialogDescription>
          Signing in will also ask for a code from an authenticator app on your phone, such as
          1Password, Google Authenticator or Microsoft Authenticator.
          {me.hasPassword && " First, confirm it's you."}
        </DialogDescription>
      </DialogHeader>
      {setup.error?.code === "REAUTH_REQUIRED" ? (
        <SignInAgain action="turn on two-step verification" returnTo={RETURN_TO} />
      ) : (
        <form
          id="mfa-start"
          noValidate
          onSubmit={(event) => {
            void submit(event);
          }}
          className="flex flex-col gap-4"
        >
          {me.hasPassword && (
            <FieldGroup>
              {/* Lets password managers match the account. */}
              <input type="email" value={me.email} autoComplete="username" readOnly hidden />
              <PasswordField control={form.control} name="currentPassword" id="mfa-password" />
            </FieldGroup>
          )}
          <FormRootError error={form.formState.errors.root?.server} problem={setup.error} />
          <DialogFooter>
            <Button type="submit" pending={setup.isPending}>
              {setup.isPending && <Spinner data-icon="inline-start" />}
              Continue
            </Button>
          </DialogFooter>
        </form>
      )}
    </>
  );
}

/** On, but the backup codes weren't made: they can be made again from the Security page. */
function CodesFailed({
  problem,
  onRetry,
  onClose,
}: {
  problem: ApiProblem;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Two-step verification is on</DialogTitle>
        <DialogDescription>
          Your backup codes couldn't be made. Try again, or later use "Get new backup codes" on this
          page.
        </DialogDescription>
      </DialogHeader>
      <FormRootError
        error={{ type: "problem", message: problemSentence(problem) }}
        problem={problem}
      />
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
        <Button onClick={onRetry}>Try again</Button>
      </DialogFooter>
    </>
  );
}
