import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { UserProfile } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useChangeEmail } from "./api";
import { PasswordField } from "./mfa-fields";
import { passwordField } from "./mfa-schemas";
import { SignInAgain } from "./sign-in-again";

const newEmail = z
  .string()
  .trim()
  .min(1, "Enter your new email address")
  .max(255, "Use 255 characters or fewer")
  .pipe(z.email("Enter an email address like name@example.com"));
const schema = z.object({ newEmail, currentPassword: passwordField });
// Single sign-on accounts have no password to give.
const ssoSchema = z.object({ newEmail, currentPassword: z.string() });
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  EMAIL_UNCHANGED: { field: "newEmail", message: "That's already your email address" },
  EMAIL_ALREADY_IN_USE: { field: "newEmail", message: "Another account uses that address" },
  INVALID_CREDENTIALS: { field: "currentPassword", message: "That isn't your password" },
};

/** "Change email…": sends a confirmation link to the new address. */
export function ChangeEmailDialog({ me }: { me: UserProfile }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">Change email…</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        {/* Mounted while open: the password goes when it closes. */}
        {open && (
          <ChangeEmailForm
            me={me}
            onSent={() => {
              setOpen(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChangeEmailForm({ me, onSent }: { me: UserProfile; onSent: () => void }) {
  const form = useForm<Values>({
    resolver: zodResolver(me.hasPassword ? schema : ssoSchema),
    defaultValues: { newEmail: "", currentPassword: "" },
  });
  const change = useChangeEmail({
    onSuccess: (pendingEmail) => {
      onSent();
      showToast((toast) => toast.success(`Check ${pendingEmail} for a link to confirm it`));
    },
    onError: (problem) => {
      if (problem.code !== "REAUTH_REQUIRED") applyServerErrors(form, problem, MESSAGES);
    },
  });
  const submit = form.handleSubmit(({ newEmail, currentPassword }) => {
    change.mutate(me.hasPassword ? { newEmail, currentPassword } : { newEmail });
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Change your email</DialogTitle>
        <DialogDescription>
          We'll send a link to the new address. Your email changes when you open it; until then you
          sign in with <span className="break-all">{me.email}</span>.
        </DialogDescription>
      </DialogHeader>
      {change.error?.code === "REAUTH_REQUIRED" ? (
        <SignInAgain action="change your email" returnTo="/account/profile" />
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            void submit(event);
          }}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            <Controller
              name="newEmail"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid || undefined}>
                  <FieldLabel htmlFor="new-email">New email</FieldLabel>
                  <Input
                    {...field}
                    id="new-email"
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    maxLength={255}
                    aria-invalid={fieldState.invalid}
                  />
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
            {me.hasPassword && (
              <>
                <input type="email" value={me.email} autoComplete="username" readOnly hidden />
                <PasswordField
                  control={form.control}
                  name="currentPassword"
                  id="email-change-password"
                />
              </>
            )}
          </FieldGroup>
          <FormRootError error={form.formState.errors.root?.server} problem={change.error} />
          <DialogFooter>
            <Button type="submit" pending={change.isPending}>
              {change.isPending && <Spinner data-icon="inline-start" />}
              Send confirmation link
            </Button>
          </DialogFooter>
        </form>
      )}
    </>
  );
}
