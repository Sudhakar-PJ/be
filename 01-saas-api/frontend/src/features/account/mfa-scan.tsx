import { zodResolver } from "@hookform/resolvers/zod";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { copyText } from "@/components/states/copy-text";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useEnableTotp, type TotpSecret } from "./api";
import { CodeField } from "./mfa-fields";
import { QrCode } from "./qr-code";
import { CODE_MESSAGES, codeField } from "./mfa-schemas";

const schema = z.object({ code: codeField });
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  INVALID_MFA_CODE: { field: "code", message: CODE_MESSAGES.INVALID_MFA_CODE },
  MFA_CODE_REPLAYED: { field: "code", message: CODE_MESSAGES.MFA_CODE_REPLAYED },
};

/** "ABCD EFGH IJKL …": easier to type into an app by hand. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

/** Only ever a link into an authenticator app. */
function appLink(uri: string): string | null {
  return uri.startsWith("otpauth://") ? uri : null;
}

/**
 * The new key for the authenticator app, and a code from it to prove it's set up. The key
 * is shown once: the API never returns it again.
 */
export function Scan({
  secret,
  password,
  onEnabled,
  onRestart,
}: {
  secret: TotpSecret;
  password: string | undefined;
  onEnabled: () => void;
  /** The key was dropped on the server (MFA_NOT_SETUP): start over. */
  onRestart: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { code: "" } });
  const enable = useEnableTotp({
    onSuccess: onEnabled,
    onError: (problem) => {
      if (problem.code === "MFA_NOT_SETUP" || problem.code === "INVALID_CREDENTIALS") {
        onRestart();
        return;
      }
      if (problem.code === "INVALID_MFA_CODE" || problem.code === "MFA_CODE_REPLAYED") {
        form.setValue("code", "");
        setAttempt((n) => n + 1);
      }
      applyServerErrors(form, problem, MESSAGES);
    },
  });
  const busy = enable.isPending || enable.isSuccess;
  const submit = form.handleSubmit(({ code }) => {
    enable.mutate(password === undefined ? { code } : { code, currentPassword: password });
  });
  const link = appLink(secret.otpauthUri);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add Docket to your authenticator app</DialogTitle>
        <DialogDescription>
          Scan this code with your authenticator app, or add an account there and enter the setup
          key (time-based). Then type the 6-digit code it shows.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        {link && <QrCode value={link} label="QR code for your authenticator app" size={176} />}
        <code
          aria-label="Setup key"
          className="rounded-md border bg-muted p-3 font-mono text-sm break-all select-all"
        >
          {grouped(secret.secret)}
        </code>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={() => {
              copyText(secret.secret, () => {
                setCopied(true);
              });
            }}
          >
            {copied ? (
              <CheckIcon data-icon="inline-start" />
            ) : (
              <CopyIcon data-icon="inline-start" />
            )}
            {copied ? "Copied" : "Copy setup key"}
          </Button>
          {link && (
            <Button variant="link" asChild>
              <a href={link}>Open in authenticator app</a>
            </Button>
          )}
        </div>
      </div>
      <form
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
        className="flex flex-col gap-4"
      >
        <CodeField
          control={form.control}
          name="code"
          id="mfa-enable-code"
          attempt={attempt}
          disabled={enable.isSuccess}
          onComplete={() => void submit()}
        />
        <FormRootError error={form.formState.errors.root?.server} problem={enable.error} />
        <DialogFooter>
          <Button type="submit" pending={busy}>
            {busy && <Spinner data-icon="inline-start" />}
            Turn on
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
