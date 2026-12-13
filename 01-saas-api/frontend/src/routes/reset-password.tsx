import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Controller, useForm } from "react-hook-form";

import { FormRootError } from "@/components/forms/form-root-error";
import { PasswordInput } from "@/components/forms/password-input";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { useResetPassword } from "@/features/auth/api";
import { AuthLayout, AuthPage } from "@/features/auth/auth-page";
import { resetPasswordSchema, type ResetPasswordValues } from "@/features/auth/schemas";
import { TextLink } from "@/features/auth/text-link";
import { tokenSearch, useEmailLinkToken } from "@/features/auth/use-email-link-token";
import { applyServerErrors } from "@/lib/forms";

// Not under the signed-out pages: a signed-in user who opens the link must reach it too,
// not be redirected home with the token thrown away.
export const Route = createFileRoute("/reset-password")({
  validateSearch: tokenSearch,
  beforeLoad: ({ context }) => context.session.boot(),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const token = useEmailLinkToken(Route.useSearch().token);
  return <AuthLayout>{token ? <ResetPasswordForm token={token} /> : <MissingLink />}</AuthLayout>;
}

function MissingLink() {
  return (
    <AuthPage
      title="This reset link can't be used"
      description="Reset links work once, for 1 hour. Ask for a new one, then use the link in the newest email."
      footer={<TextLink to="/login">Back to sign in</TextLink>}
    >
      <Button asChild>
        <Link to="/forgot-password">Send a new link</Link>
      </Button>
    </AuthPage>
  );
}

function ResetPasswordForm({ token }: { token: string }) {
  const navigate = useNavigate();
  const form = useForm<ResetPasswordValues>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { newPassword: "" },
  });
  const reset = useResetPassword({
    onSuccess: () => {
      void navigate({ to: "/login", search: { reason: "password-reset" }, replace: true });
    },
    onError: (error) => {
      if (error.code === "INVALID_RESET_TOKEN") return; // the page changes to say so
      applyServerErrors(form, error);
    },
  });

  if (reset.error?.code === "INVALID_RESET_TOKEN") return <MissingLink />;

  const busy = reset.isPending || reset.isSuccess;
  return (
    <AuthPage
      title="Choose a new password"
      description="You'll be signed out on every device, then you can sign in with the new password."
    >
      <form
        noValidate
        onSubmit={(event) => {
          void form.handleSubmit((values) => {
            reset.mutate({ token, newPassword: values.newPassword });
          })(event);
        }}
        className="flex flex-col gap-6"
      >
        <FieldGroup>
          <Controller
            name="newPassword"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="reset-password">New password</FieldLabel>
                <PasswordInput
                  {...field}
                  id="reset-password"
                  autoComplete="new-password"
                  autoFocus
                  aria-invalid={fieldState.invalid}
                  aria-describedby="reset-password-help"
                />
                <FieldDescription id="reset-password-help">At least 8 characters.</FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>
        <FormRootError error={form.formState.errors.root?.server} problem={reset.error} />
        <Button type="submit" disabled={busy}>
          {busy && <Spinner data-icon="inline-start" />}
          Change password
        </Button>
      </form>
    </AuthPage>
  );
}
