import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { PasswordInput } from "@/components/forms/password-input";
import { problemSentence } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspaces } from "@/features/workspaces/api";
import type { UserProfile } from "@/lib/api/responses";

import { useDeleteAccount } from "./api";

export function DeleteAccount({ me }: { me: UserProfile }) {
  return (
    <section aria-labelledby="delete-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="delete-heading" className="text-base font-semibold">
          Delete account
        </h2>
        <p className="text-sm text-muted-foreground">
          Erases your name, email and sign-in details, and takes you out of every workspace. What
          you wrote in workspaces stays, without your name. This can't be undone.
        </p>
      </div>
      <DeleteAccountDialog me={me}>
        <Button variant="destructive" className="self-start">
          Delete account…
        </Button>
      </DeleteAccountDialog>
    </section>
  );
}

function DeleteAccountDialog({ me, children }: { me: UserProfile; children: ReactNode }) {
  const { session } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  // Lives only in this dialog: dropped when it closes.
  const [password, setPassword] = useState("");
  const askPassword = me.hasPassword !== false;
  const remove = useDeleteAccount({
    onSuccess: async () => {
      await session.logout();
      await navigate({ to: "/login", search: { reason: "account-deleted" }, replace: true });
    },
    onError: (problem) => {
      // Shown in the dialog, not as a toast. A wrong password puts the cursor back in it.
      if (problem.code === "INVALID_CREDENTIALS") {
        requestAnimationFrame(() => document.getElementById("delete-password")?.focus());
      }
    },
  });
  const matches = typed.trim().toLowerCase() === me.email.toLowerCase();
  const ready = matches && (!askPassword || password.length > 0);
  const code = remove.error?.code;
  const busy = remove.isPending || remove.isSuccess;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        setTyped("");
        setPassword("");
        remove.reset();
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete your account?</AlertDialogTitle>
          <AlertDialogDescription>
            This erases your account for good. Type your email,{" "}
            <span className="font-medium break-all text-foreground">{me.email}</span>, to confirm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {code === "SOLE_OWNER_CANNOT_ANONYMIZE" ? (
          <SoleOwner />
        ) : (
          <form
            id="delete-account"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (ready && !busy) remove.mutate(askPassword ? { currentPassword: password } : {});
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="delete-email">Your email</FieldLabel>
                <Input
                  id="delete-email"
                  type="email"
                  autoComplete="off"
                  spellCheck={false}
                  value={typed}
                  onChange={(event) => {
                    setTyped(event.target.value);
                  }}
                />
              </Field>
              {askPassword && (
                <Field data-invalid={code === "INVALID_CREDENTIALS" || undefined}>
                  <FieldLabel htmlFor="delete-password">Password</FieldLabel>
                  <PasswordInput
                    id="delete-password"
                    autoComplete="current-password"
                    value={password}
                    aria-invalid={code === "INVALID_CREDENTIALS"}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (code === "INVALID_CREDENTIALS") remove.reset();
                    }}
                  />
                  {code === "INVALID_CREDENTIALS" && (
                    <FieldError>That isn't your password.</FieldError>
                  )}
                </Field>
              )}
            </FieldGroup>
          </form>
        )}
        {code === "REAUTH_REQUIRED" && !askPassword ? (
          <p role="alert" className="text-sm text-destructive-text">
            For your security, sign in again first, then delete your account within 10 minutes.
          </p>
        ) : (
          remove.error &&
          code !== "INVALID_CREDENTIALS" &&
          code !== "SOLE_OWNER_CANNOT_ANONYMIZE" && (
            <FormRootError
              error={{ type: "problem", message: problemSentence(remove.error) }}
              problem={remove.error}
            />
          )
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          {code === "REAUTH_REQUIRED" && !askPassword ? (
            <Button
              onClick={() => {
                void session
                  .logout()
                  .then(() => navigate({ to: "/login", search: { returnTo: "/account/profile" } }));
              }}
            >
              Sign in again
            </Button>
          ) : (
            code !== "SOLE_OWNER_CANNOT_ANONYMIZE" && (
              <Button
                type="submit"
                form="delete-account"
                variant="destructive"
                disabled={!ready || busy}
              >
                {busy && <Spinner data-icon="inline-start" />}
                Delete account
              </Button>
            )
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The API refuses while the user is a workspace's only owner. */
function SoleOwner() {
  const owned = useWorkspaces().data?.filter((w) => w.role === "OWNER") ?? [];
  return (
    <div role="alert" className="flex flex-col gap-2 text-sm">
      <p>
        You're the only owner of a workspace. In each workspace you own, make someone else an owner
        first (Settings, Members), then come back.
      </p>
      {owned.length > 0 && (
        <ul className="flex flex-col gap-1">
          {owned.map((w) => (
            <li key={w.id}>
              <Link
                to="/w/$workspaceId/settings/members"
                params={{ workspaceId: w.id }}
                className="break-words underline underline-offset-4"
              >
                {w.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
