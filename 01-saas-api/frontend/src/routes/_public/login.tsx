import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon, InfoIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AuthPage } from "@/features/auth/auth-page";
import { LoginForm } from "@/features/auth/login-form";
import { MfaForm } from "@/features/auth/mfa-form";
import { TextLink } from "@/features/auth/text-link";

export type LoginReason = "session-ended" | "password-reset" | "account-deleted";

interface LoginSearch {
  returnTo?: string | undefined;
  reason?: LoginReason | undefined;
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
  }),
  component: Login,
});

interface Challenge {
  mfaToken: string;
  email: string;
}

function Login() {
  const { reason, returnTo } = Route.useSearch();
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
          onRestart={(message) => {
            setRestartMessage(message);
            setChallenge(null);
          }}
        />
      </AuthPage>
    );
  }

  const notice = reason ? REASONS[reason] : null;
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
      {restartMessage ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertDescription>{restartMessage}</AlertDescription>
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
    </AuthPage>
  );
}
