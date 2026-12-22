import { useRef, useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { ErrorState } from "@/components/states/error-state";
import { notifyFailure, problemSentence, showToast } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

import { useRevokeOtherSessions, useRevokeSession, useSessions } from "./api";
import { describeDevice } from "./describe";
import type { AccountSession } from "./schemas";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function deviceLabel(session: AccountSession): string {
  return describeDevice(session.userAgent) ?? session.deviceName ?? "Unknown device";
}

export function Sessions() {
  const sessions = useSessions();
  const heading = useRef<HTMLHeadingElement>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const rows = sessions.data ?? [];
  const others = rows.filter((s) => !s.current).length;

  return (
    <section aria-labelledby="sessions-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="sessions-heading"
            ref={heading}
            tabIndex={-1}
            className="text-base font-semibold outline-none"
          >
            Where you're signed in
          </h2>
          <p className="text-sm text-muted-foreground">
            Browsers and devices signed in to your account. A device you sign out loses access
            straight away.
          </p>
        </div>
        {others > 0 && (
          <Button
            variant="outline"
            className="self-start sm:self-auto"
            onClick={() => {
              setConfirmOthers(true);
            }}
          >
            Sign out everywhere else…
          </Button>
        )}
      </div>
      {sessions.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : (
        <ul aria-label="Sessions" className="divide-y rounded-lg border">
          {rows.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              onGone={() => {
                // The row and its button are gone: keep focus on the section.
                requestAnimationFrame(() => heading.current?.focus());
              }}
            />
          ))}
        </ul>
      )}
      <SignOutOthersDialog
        open={confirmOthers}
        count={others}
        onClose={() => {
          setConfirmOthers(false);
        }}
      />
    </section>
  );
}

function SessionRow({ session, onGone }: { session: AccountSession; onGone: () => void }) {
  const device = deviceLabel(session);
  const revoke = useRevokeSession({
    onSuccess: () => {
      showToast((toast) => toast.success(`${device} signed out`));
      onGone();
    },
    onError: (problem) => {
      if (problem.code === "SESSION_NOT_FOUND") {
        showToast((toast) => toast.info(`${device} was already signed out`));
        onGone();
        return;
      }
      notifyFailure(`Couldn't sign out ${device}`, problem);
    },
  });
  const where = [session.ipAddress, `active ${when.format(new Date(session.lastActiveAt))}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="min-w-0 break-words">{device}</span>
          {session.current && <Badge variant="secondary">This browser</Badge>}
        </p>
        <span className="text-sm break-words text-muted-foreground tabular-nums">{where}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          Signed in {when.format(new Date(session.createdAt))}
        </span>
      </div>
      {!session.current && (
        <Button
          variant="outline"
          size="sm"
          className="self-start sm:self-auto"
          pending={revoke.isPending}
          aria-label={`Sign out ${device}${session.ipAddress ? `, ${session.ipAddress}` : ""}`}
          onClick={() => {
            revoke.mutate({ id: session.id });
          }}
        >
          {revoke.isPending && <Spinner data-icon="inline-start" />}
          Sign out
        </Button>
      )}
    </li>
  );
}

function SignOutOthersDialog({
  open,
  count,
  onClose,
}: {
  open: boolean;
  count: number;
  onClose: () => void;
}) {
  const revoke = useRevokeOtherSessions({
    onSuccess: (revoked) => {
      onClose();
      showToast((toast) =>
        toast.success(
          revoked === 1
            ? "Signed out 1 other session"
            : `Signed out ${String(revoked)} other sessions`,
        ),
      );
    },
    onError: () => {
      // Shown in the dialog.
    },
  });
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || revoke.isPending) return;
        revoke.reset();
        onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out everywhere else?</AlertDialogTitle>
          <AlertDialogDescription>
            {count === 1 ? "1 other session" : `${String(count)} other sessions`} will need to sign
            in again. You stay signed in here.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FormRootError
          error={
            revoke.error ? { type: "problem", message: problemSentence(revoke.error) } : undefined
          }
          problem={revoke.error ?? undefined}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={revoke.isPending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            pending={revoke.isPending}
            onClick={() => {
              revoke.mutate();
            }}
          >
            {revoke.isPending && <Spinner data-icon="inline-start" />}
            Sign out other sessions
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
