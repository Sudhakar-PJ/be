import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useConfirmEmailChange } from "@/features/account/api";
import { AuthLayout, AuthPage } from "@/features/auth/auth-page";
import { tokenSearch, useEmailLinkToken } from "@/features/auth/use-email-link-token";
import { useSessionState } from "@/hooks/use-session-state";
import { qk } from "@/lib/api/query-keys";

// Signed in or not, in any browser: the link works either way, so this page sits outside
// both guards (like /verify-email).
export const Route = createFileRoute("/confirm-email-change")({
  validateSearch: tokenSearch,
  beforeLoad: ({ context }) => context.session.boot(),
  component: ConfirmEmailChangePage,
});

function ConfirmEmailChangePage() {
  const token = useEmailLinkToken(Route.useSearch().token);
  return <AuthLayout>{token ? <Confirm token={token} /> : <LinkUnusable />}</AuthLayout>;
}

function Confirm({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const signedIn = useSessionState().status === "signed-in";
  const confirm = useConfirmEmailChange({
    onSuccess: () => {
      // The refresh brought the new address; the pending note on Profile goes with it.
      void queryClient.invalidateQueries({ queryKey: qk.me() });
    },
    onError: () => {
      // Shown on this page, not as a toast.
    },
  });
  const { mutate } = confirm;

  // Once: the token is single-use, so a second request would report it as invalid.
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    mutate({ token });
  }, [mutate, token]);

  if (confirm.isSuccess) {
    return (
      <AuthPage
        title="Email changed"
        description={
          signedIn
            ? "Your new address is confirmed. Sign in with it from now on."
            : "Your new address is confirmed. Sign in with it to continue."
        }
      >
        <Button asChild>
          {signedIn ? <Link to="/">Continue to Docket</Link> : <Link to="/login">Sign in</Link>}
        </Button>
      </AuthPage>
    );
  }

  if (confirm.error?.code === "INVALID_EMAIL_CHANGE_TOKEN") return <LinkUnusable />;

  if (confirm.error?.code === "EMAIL_ALREADY_IN_USE") {
    return (
      <AuthPage
        title="That address is taken now"
        description="Another account started using it after you asked for the change, so your email wasn't changed. You can choose a different address in your account settings."
      >
        <AccountLink />
      </AuthPage>
    );
  }

  if (confirm.isError) {
    return (
      <ErrorState
        as="page"
        error={confirm.error}
        onRetry={() => {
          mutate({ token });
        }}
      />
    );
  }

  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      Confirming your new email…
    </div>
  );
}

function AccountLink() {
  const signedIn = useSessionState().status === "signed-in";
  return (
    <Button asChild>
      {signedIn ? (
        <Link to="/account/profile">Go to your account</Link>
      ) : (
        <Link to="/login" search={{ returnTo: "/account/profile" }}>
          Sign in
        </Link>
      )}
    </Button>
  );
}

function LinkUnusable() {
  return (
    <AuthPage
      title="This link can't be used"
      description="Email change links work once, for 24 hours, and only the newest one works. If your email hasn't changed yet, ask for a new link from your account."
    >
      <AccountLink />
    </AuthPage>
  );
}
