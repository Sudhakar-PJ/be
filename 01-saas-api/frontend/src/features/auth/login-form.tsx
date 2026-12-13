import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";

import { FormRootError } from "@/components/forms/form-root-error";
import { PasswordInput } from "@/components/forms/password-input";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useLogin } from "./api";
import { loginSchema, type LoginValues } from "./schemas";
import { TextLink } from "./text-link";

const MESSAGES: CodeMessages<LoginValues> = {
  // Never say which of the two was wrong.
  INVALID_CREDENTIALS: { root: "Email or password is incorrect." },
};

interface LoginFormProps {
  defaultEmail?: string;
  /** Kept for the forgot-password link, so the user comes back to the same place. */
  returnTo?: string | undefined;
  onMfaRequired: (challenge: { mfaToken: string; email: string }) => void;
}

export function LoginForm({ defaultEmail = "", returnTo, onMfaRequired }: LoginFormProps) {
  const form = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: defaultEmail, password: "" },
  });
  const login = useLogin({
    onSuccess: (outcome, values) => {
      // Signed in: the session change sends the page on. MFA: the next step.
      if (outcome.kind === "mfa")
        onMfaRequired({ mfaToken: outcome.mfaToken, email: values.email });
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
      if (error.code === "INVALID_CREDENTIALS") {
        form.resetField("password");
        form.setFocus("password");
      }
    },
  });
  // Also while the page moves on after a successful sign-in.
  const busy = login.isPending || (login.isSuccess && login.data.kind === "signed-in");

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          login.mutate(values);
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
              <FieldLabel htmlFor="login-email">Email</FieldLabel>
              <Input
                {...field}
                id="login-email"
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
        <Controller
          name="password"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="login-password">Password</FieldLabel>
              <PasswordInput
                {...field}
                id="login-password"
                autoComplete="current-password"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
              {/* After the field, so Tab goes email → password → sign in. */}
              <TextLink
                to="/forgot-password"
                search={returnTo ? { returnTo } : {}}
                className="w-fit text-sm"
              >
                Forgot password?
              </TextLink>
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={login.error} />
      <Button type="submit" disabled={busy}>
        {busy && <Spinner data-icon="inline-start" />}
        Sign in
      </Button>
    </form>
  );
}
