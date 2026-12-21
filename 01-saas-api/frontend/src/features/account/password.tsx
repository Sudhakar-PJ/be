import { zodResolver } from "@hookform/resolvers/zod";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { PasswordInput } from "@/components/forms/password-input";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { newPassword } from "@/features/auth/schemas";
import type { UserProfile } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useChangePassword } from "./api";

const schema = z
  .object({ currentPassword: z.string().min(1, "Enter your current password"), newPassword })
  .refine((v) => v.newPassword !== v.currentPassword, {
    path: ["newPassword"],
    error: "Choose a password different from the current one",
  });
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  // A wrong password here is the user's to fix, not a signed-out session.
  INVALID_CREDENTIALS: { field: "currentPassword", message: "That isn't your current password" },
};

export function ChangePassword({ me }: { me: UserProfile }) {
  const { session } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: "", newPassword: "" },
  });
  const change = useChangePassword({
    onSuccess: async () => {
      // The API has already signed out every session, this one included.
      await session.logout();
      await navigate({ to: "/login", search: { reason: "password-reset" }, replace: true });
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });

  if (me.hasPassword === false) {
    return (
      <section aria-labelledby="password-heading" className="flex flex-col gap-3">
        <h2 id="password-heading" className="text-base font-semibold">
          Password
        </h2>
        <p className="text-sm text-muted-foreground">
          You sign in with single sign-on, so there's no Docket password to change.
        </p>
      </section>
    );
  }

  const busy = change.isPending || change.isSuccess;
  return (
    <section aria-labelledby="password-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="password-heading" className="text-base font-semibold">
          Password
        </h2>
        <p className="text-sm text-muted-foreground">
          Changing it signs you out everywhere, here too. Then sign in with the new one.
        </p>
      </div>
      <form
        noValidate
        onSubmit={(event) =>
          void form.handleSubmit((values) => {
            change.mutate(values);
          })(event)
        }
        className="flex max-w-md flex-col gap-4 rounded-lg border p-3"
      >
        {/* Lets password managers file the new password under the right account. */}
        <input type="email" value={me.email} autoComplete="username" readOnly hidden />
        <FieldGroup>
          <Controller
            name="currentPassword"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="current-password">Current password</FieldLabel>
                <PasswordInput
                  {...field}
                  id="current-password"
                  autoComplete="current-password"
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            name="newPassword"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="new-password">New password</FieldLabel>
                <PasswordInput
                  {...field}
                  id="new-password"
                  autoComplete="new-password"
                  aria-invalid={fieldState.invalid}
                  aria-describedby="new-password-help"
                />
                <FieldDescription id="new-password-help">At least 8 characters.</FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>
        <FormRootError error={form.formState.errors.root?.server} problem={change.error} />
        <Button type="submit" className="self-start" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          Change password
        </Button>
      </form>
    </section>
  );
}
