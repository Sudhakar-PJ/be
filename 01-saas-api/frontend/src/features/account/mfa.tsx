import { useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { UserProfile } from "@/lib/api/responses";

import { DisableMfaDialog, RegenerateCodesDialog } from "./mfa-manage";
import { MfaSetupDialog } from "./mfa-setup";

type Open = "setup" | "codes" | "disable" | null;

export function TwoStepVerification({ me }: { me: UserProfile }) {
  const [open, setOpen] = useState<Open>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const show = (which: Exclude<Open, null>) => (event: { currentTarget: HTMLElement }) => {
    setOpener(event.currentTarget);
    setOpen(which);
  };
  const close = () => {
    setOpen(null);
  };
  // The dialogs unmount on close: focus goes back to the button that opened one, or to the
  // heading when that button is gone (turning it on swaps "Set up" for "Turn off").
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    (opener?.isConnected ? opener : heading.current)?.focus();
  };

  return (
    <section aria-labelledby="mfa-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="mfa-heading"
          ref={heading}
          tabIndex={-1}
          className="flex items-center gap-2 text-base font-semibold outline-none"
        >
          Two-step verification
          {/* A space keeps the name readable: "Two-step verification On". */}{" "}
          <Badge
            variant="secondary"
            className={me.mfaEnabled ? "bg-success-subtle text-success-text" : undefined}
          >
            {me.mfaEnabled ? "On" : "Off"}
          </Badge>
        </h2>
        <p className="text-sm text-muted-foreground">
          {me.mfaEnabled
            ? "Signing in asks for a code from your authenticator app, or one of your backup codes."
            : "Ask for a code from an authenticator app when you sign in, so a stolen password isn't enough."}
        </p>
        {me.mfaEnabled && me.backupCodesRemaining !== null && (
          <BackupCodesLeft count={me.backupCodesRemaining} />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {me.mfaEnabled ? (
          <>
            <Button variant="outline" onClick={show("codes")}>
              Get new backup codes…
            </Button>
            <Button variant="outline" onClick={show("disable")}>
              Turn off…
            </Button>
          </>
        ) : (
          <Button onClick={show("setup")}>Set up two-step verification…</Button>
        )}
      </div>
      {open === "setup" && (
        <MfaSetupDialog me={me} onClose={close} onCloseAutoFocus={restoreFocus} />
      )}
      {open === "codes" && (
        <RegenerateCodesDialog me={me} onClose={close} onCloseAutoFocus={restoreFocus} />
      )}
      {open === "disable" && (
        <DisableMfaDialog me={me} onClose={close} onCloseAutoFocus={restoreFocus} />
      )}
    </section>
  );
}

/** At or below this many unused backup codes, suggest making new ones. */
const LOW_BACKUP_CODES = 2;

function BackupCodesLeft({ count }: { count: number }) {
  const left =
    count === 0
      ? "No backup codes left"
      : count === 1
        ? "1 backup code left"
        : `${String(count)} backup codes left`;
  if (count > LOW_BACKUP_CODES) {
    return <p className="text-sm text-muted-foreground tabular-nums">{left}.</p>;
  }
  return (
    <p className="text-sm font-medium text-warning-text tabular-nums">
      {left}. Get new ones so you can still sign in if you lose your phone.
    </p>
  );
}
