import { MailWarningIcon } from "lucide-react";

import { useMe } from "@/features/account/me";

import { ResendButton } from "./resend-verification";
import { useResendToMe } from "./use-resend-to-me";

/** Above every signed-in page until the address is confirmed. */
export function VerifyEmailBanner() {
  const me = useMe();
  if (!me.data || me.data.isVerified) return null;
  return <Banner email={me.data.email} />;
}

function Banner({ email }: { email: string }) {
  const state = useResendToMe();
  const address = <span className="break-all text-foreground">{email}</span>;
  return (
    <section
      aria-label="Email verification"
      className="flex flex-col gap-3 border-b bg-info-subtle px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between md:px-6"
    >
      <div className="flex items-start gap-2">
        <MailWarningIcon className="mt-0.5 size-4 shrink-0 text-info-text" />
        <p aria-live="polite">
          <span className="font-medium">Confirm your email address.</span>{" "}
          {state.errorText ? (
            <span className="text-destructive-text">{state.errorText}</span>
          ) : state.resend.isSuccess ? (
            <span className="text-muted-foreground">
              We sent a new link to {address}. It works for 24 hours.
            </span>
          ) : (
            <span className="text-muted-foreground">
              We sent a link to {address}. Open it to finish setting up your account.
            </span>
          )}
        </p>
      </div>
      <div className="shrink-0 pl-6 sm:pl-0">
        <ResendButton state={state} variant="outline" />
      </div>
    </section>
  );
}
