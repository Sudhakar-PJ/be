import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";

import { FormRootError } from "@/components/forms/form-root-error";
import { PasswordInput } from "@/components/forms/password-input";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { useSignup } from "./api";
import { signupSchema, type SignupValues } from "./schemas";
import { TextLink } from "./text-link";

const MESSAGES: CodeMessages<SignupValues> = {
  EMAIL_ALREADY_EXISTS: {
    field: "email",
    message: "An account with this email already exists.",
  },
};

export function SignupForm({ returnTo }: { returnTo?: string | undefined }) {
  const form = useForm<SignupValues>({
    resolver: zodResolver(signupSchema),
    defaultValues: { fullName: "", email: "", password: "" },
  });
  const signup = useSignup({
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });
  const busy = signup.isPending || signup.isSuccess;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        void form.handleSubmit((values) => {
          signup.mutate(values);
        })(event);
      }}
      className="flex flex-col gap-6"
    >
      <FieldGroup>
        <Controller
          name="fullName"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="signup-name">Full name</FieldLabel>
              <Input
                {...field}
                id="signup-name"
                autoComplete="name"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="email"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="signup-email">Email</FieldLabel>
              <Input
                {...field}
                id="signup-email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                autoCapitalize="none"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
              {fieldState.error?.type === "EMAIL_ALREADY_EXISTS" && (
                <p className="text-sm">
                  <TextLink to="/login" search={returnTo ? { returnTo } : {}}>
                    Sign in instead
                  </TextLink>{" "}
                  <span className="text-muted-foreground">or</span>{" "}
                  <TextLink to="/forgot-password" search={returnTo ? { returnTo } : {}}>
                    reset your password
                  </TextLink>
                </p>
              )}
            </Field>
          )}
        />
        <Controller
          name="password"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="signup-password">Password</FieldLabel>
              <PasswordInput
                {...field}
                id="signup-password"
                autoComplete="new-password"
                aria-invalid={fieldState.invalid}
                aria-describedby="signup-password-help"
              />
              <FieldDescription id="signup-password-help">At least 8 characters.</FieldDescription>
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={signup.error} />
      <Button type="submit" disabled={busy}>
        {busy && <Spinner data-icon="inline-start" />}
        Create account
      </Button>
    </form>
  );
}
