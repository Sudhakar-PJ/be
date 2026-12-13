import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useVerifyEmail } from "@/features/auth/api";
import { AuthLayout, AuthPage } from "@/features/auth/auth-page";
import { ResendVerificationButton } from "@/features/auth/resend-verification";
import { tokenSearch, useEmailLinkToken } from "@/features/auth/use-email-link-token";
import { useSessionState } from "@/hooks/use-session-state";
import { qk } from "@/lib/api/query-keys";

// Signed in or not: the link works either way, so this page sits outside both guards.
export const Route = createFileRoute("/verify-email")({
  validateSearch: tokenSearch,
  beforeLoad: ({ context }) => context.session.boot(),
  component: VerifyEmailPage,
});

function VerifyEmailPage() {
  const token = useEmailLinkToken(Route.useSearch().token);
  return <AuthLayout>{token ? <Verify token={token} /> : <LinkUnusable />}</AuthLayout>;
}

function Verify({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const signedIn = useSessionState().status === "signed-in";
  const verify = useVerifyEmail({
    onSuccess: () => {
      // The banner in the app reads isVerified from here.
      void queryClient.invalidateQueries({ queryKey: qk.me() });
    },
    onError: () => {
      // Shown on this page, not as a toast.
    },
  });
  const { mutate } = verify;

  // Once: the token is single-use, so a second request would report it as invalid.
  // (React's development double-run keeps refs, so this holds there too.)
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    mutate({ token });
  }, [mutate, token]);

  if (verify.isSuccess) {
    return (
      <AuthPage
        title="Email verified"
        description={
          signedIn
            ? "Thanks for confirming your address."
            : "Thanks for confirming your address. Sign in to continue."
        }
      >
        <Button asChild>
          {signedIn ? <Link to="/">Continue to Docket</Link> : <Link to="/login">Sign in</Link>}
        </Button>
      </AuthPage>
    );
  }

  if (verify.error?.code === "INVALID_VERIFICATION_TOKEN") return <LinkUnusable />;

  if (verify.isError) {
    return (
      <ErrorState
        as="page"
        error={verify.error}
        onRetry={() => {
          mutate({ token });
        }}
      />
    );
  }

  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      Verifying your email…
    </div>
  );
}

function LinkUnusable() {
  const signedIn = useSessionState().status === "signed-in";
  return (
    <AuthPage
      title="This verification link can't be used"
      description={
        signedIn
          ? "Verification links work once, for 24 hours. If your address isn't confirmed yet, send a new link."
          : "Verification links work once, for 24 hours. If you've already confirmed your address, there's nothing more to do. Otherwise, sign in to send a new link."
      }
      footer={
        signedIn ? (
          <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
            Continue to Docket
          </Link>
        ) : undefined
      }
    >
      {signedIn ? (
        <ResendVerificationButton />
      ) : (
        <Button asChild>
          <Link to="/login">Sign in</Link>
        </Button>
      )}
    </AuthPage>
  );
}
