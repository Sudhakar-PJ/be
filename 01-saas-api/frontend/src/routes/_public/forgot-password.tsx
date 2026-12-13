import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute } from "@tanstack/react-router";
import { MailCheckIcon } from "lucide-react";
import { Controller, useForm } from "react-hook-form";

import { FormRootError } from "@/components/forms/form-root-error";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useForgotPassword } from "@/features/auth/api";
import { AuthPage } from "@/features/auth/auth-page";
import { emailSchema, type EmailValues } from "@/features/auth/schemas";
import { TextLink } from "@/features/auth/text-link";
import { applyServerErrors } from "@/lib/forms";

export const Route = createFileRoute("/_public/forgot-password")({
  // Every key, undefined when invalid: the router lays this over the raw URL params.
  validateSearch: (search: Record<string, unknown>): { returnTo?: string | undefined } => ({
    returnTo: typeof search.returnTo === "string" ? search.returnTo : undefined,
  }),
  component: ForgotPassword,
});

function ForgotPassword() {
  const { returnTo } = Route.useSearch();
  const form = useForm<EmailValues>({
    resolver: zodResolver(emailSchema),
    defaultValues: { email: "" },
  });
  const send = useForgotPassword({
    onError: (error) => {
      applyServerErrors(form, error);
    },
  });
  const backToSignIn = (
    <TextLink to="/login" search={returnTo ? { returnTo } : {}}>
      Back to sign in
    </TextLink>
  );

  if (send.isSuccess) {
    return (
      <AuthPage
        title="Check your email"
        description={
          <>
            If an account exists for{" "}
            <span className="font-medium break-all text-foreground">{send.variables.email}</span>,
            we've sent a link to choose a new password. The link works for 1 hour.
          </>
        }
        footer={backToSignIn}
      >
        <div className="flex items-start gap-3 rounded-lg border bg-muted/50 p-3 text-sm">
          <MailCheckIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p>
            Nothing there after a few minutes? Check your spam folder, or{" "}
            <Button
              variant="link"
              className="h-auto p-0 align-baseline"
              onClick={() => {
                send.reset();
              }}
            >
              try a different address
            </Button>
            .
          </p>
        </div>
      </AuthPage>
    );
  }

  return (
    <AuthPage
      title="Reset your password"
      description="Enter the email you sign in with, and we'll send you a link to choose a new password."
      footer={backToSignIn}
    >
      <form
        noValidate
        onSubmit={(event) => {
          void form.handleSubmit((values) => {
            send.mutate(values);
          })(event);
        }}
        className="flex flex-col gap-6"
      >
        <FieldGroup>
          <Controller
            name="email"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="forgot-email">Email</FieldLabel>
                <Input
                  {...field}
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>
        <FormRootError error={form.formState.errors.root?.server} problem={send.error} />
        <Button type="submit" disabled={send.isPending}>
          {send.isPending && <Spinner data-icon="inline-start" />}
          Send reset link
        </Button>
      </form>
    </AuthPage>
  );
}
