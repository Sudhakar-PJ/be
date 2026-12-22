import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon, InfoIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AuthPage } from "@/features/auth/auth-page";
import { LoginForm } from "@/features/auth/login-form";
import { MfaForm } from "@/features/auth/mfa-form";
import { passwordRestartMessage } from "@/features/auth/mfa-restart";
import { isProblemCode, ssoErrorMessage } from "@/features/auth/sso";
import { SsoButtons } from "@/features/auth/sso-buttons";
import { TextLink } from "@/features/auth/text-link";

export type LoginReason = "session-ended" | "password-reset" | "account-deleted";

interface LoginSearch {
  returnTo?: string | undefined;
  reason?: LoginReason | undefined;
  /** Single sign-on came back with this problem code (from /sso/callback). */
  ssoError?: string | undefined;
}

const REASONS: Record<LoginReason, { title: string; body: string }> = {
  "session-ended": {
    title: "Your session ended",
    body: "For your security you were signed out. Sign in again to pick up where you left off.",
  },
  "password-reset": {
    title: "Password changed",
    body: "Sign in with your new password. Every other device was signed out.",
  },
  "account-deleted": {
    title: "Your account was deleted",
    body: "Your name, email and sign-in details are erased. You can sign up again any time.",
  },
};

export const Route = createFileRoute("/_public/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    // Every key, undefined when invalid: the router lays this over the raw URL params.
    // returnTo is kept as given; safeReturnTo() checks it before anything navigates there.
    returnTo: typeof search.returnTo === "string" ? search.returnTo : undefined,
    reason:
      typeof search.reason === "string" && search.reason in REASONS
        ? (search.reason as LoginReason)
        : undefined,
    ssoError: isProblemCode(search.ssoError) ? search.ssoError : undefined,
  }),
  component: Login,
});

interface Challenge {
  mfaToken: string;
  email: string;
}

function Login() {
  const { reason, returnTo, ssoError } = Route.useSearch();
  // The MFA challenge lives only here: not in the URL, storage or the Query cache.
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [email, setEmail] = useState("");
  const [restartMessage, setRestartMessage] = useState<string | null>(null);

  if (challenge) {
    return (
      <AuthPage
        title="Two-step verification"
        description={
          <>
            Signing in as <span className="font-medium text-foreground">{challenge.email}</span>.
          </>
        }
      >
        <MfaForm
          mfaToken={challenge.mfaToken}
          onRestart={(code) => {
            setRestartMessage(code === null ? null : passwordRestartMessage(code));
            setChallenge(null);
          }}
        />
      </AuthPage>
    );
  }

  const notice = reason ? REASONS[reason] : null;
  // The newest problem wins: a failed second step here, else what single sign-on reported.
  const problem = restartMessage ?? (ssoError ? ssoErrorMessage(ssoError) : null);
  return (
    <AuthPage
      title="Sign in to Docket"
      footer={
        <>
          New to Docket?{" "}
          <TextLink to="/signup" search={returnTo ? { returnTo } : {}}>
            Create an account
          </TextLink>
        </>
      }
    >
      {problem ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : (
        notice && (
          <Alert>
            <InfoIcon />
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>{notice.body}</AlertDescription>
          </Alert>
        )
      )}
      <LoginForm
        defaultEmail={email}
        returnTo={returnTo}
        onMfaRequired={(next) => {
          setEmail(next.email);
          setRestartMessage(null);
          setChallenge(next);
        }}
      />
      <SsoButtons returnTo={returnTo} />
    </AuthPage>
  );
}
