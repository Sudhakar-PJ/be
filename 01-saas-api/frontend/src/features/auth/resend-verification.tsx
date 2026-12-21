import { MailIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { useResendToMe } from "./use-resend-to-me";

export function ResendButton({
  state,
  variant = "default",
}: {
  state: ReturnType<typeof useResendToMe>;
  variant?: "default" | "outline";
}) {
  const { email, resend, send } = state;
  return (
    <Button
      variant={variant}
      size={variant === "outline" ? "sm" : "default"}
      disabled={!email}
      pending={resend.isPending}
      onClick={send}
    >
      {resend.isPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <MailIcon data-icon="inline-start" />
      )}
      {resend.isSuccess ? "Send again" : "Send a new link"}
    </Button>
  );
}

/** The button with its outcome underneath: for pages about verification. */
export function ResendVerificationButton({
  variant = "default",
}: {
  variant?: "default" | "outline";
}) {
  const state = useResendToMe();
  return (
    <div className="flex flex-col items-start gap-2">
      <ResendButton state={state} variant={variant} />
      <p aria-live="polite" className="text-sm empty:hidden">
        {state.resend.isSuccess && state.email && (
          <span className="text-muted-foreground">
            Sent to <span className="font-medium break-all text-foreground">{state.email}</span>.
            The link works for 24 hours.
          </span>
        )}
        {state.errorText && <span className="text-destructive-text">{state.errorText}</span>}
      </p>
    </div>
  );
}
