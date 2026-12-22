import { createFileRoute } from "@tanstack/react-router";

import { AuthPage } from "@/features/auth/auth-page";
import { SignupForm } from "@/features/auth/signup-form";
import { SsoButtons } from "@/features/auth/sso-buttons";
import { TextLink } from "@/features/auth/text-link";

export const Route = createFileRoute("/_public/signup")({
  // Every key, undefined when invalid: the router lays this over the raw URL params.
  validateSearch: (search: Record<string, unknown>): { returnTo?: string | undefined } => ({
    returnTo: typeof search.returnTo === "string" ? search.returnTo : undefined,
  }),
  component: Signup,
});

function Signup() {
  const { returnTo } = Route.useSearch();
  return (
    <AuthPage
      title="Create your Docket account"
      description="We'll send a link to confirm your email address."
      footer={
        <>
          Already have an account?{" "}
          <TextLink to="/login" search={returnTo ? { returnTo } : {}}>
            Sign in
          </TextLink>
        </>
      }
    >
      <SignupForm returnTo={returnTo} />
      <SsoButtons returnTo={returnTo} />
    </AuthPage>
  );
}
