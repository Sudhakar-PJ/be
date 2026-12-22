import { createFileRoute, Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { ErrorState } from "@/components/states/error-state";
import { Spinner } from "@/components/ui/spinner";
import { AuthLayout, AuthPage } from "@/features/auth/auth-page";
import { MfaForm } from "@/features/auth/mfa-form";
import {
  parseSsoFragment,
  readChallengeEmail,
  SSO_NO_SESSION,
  takeSsoReturnTo,
} from "@/features/auth/sso";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useSessionState } from "@/hooks/use-session-state";

/*
 * Where single sign-on comes back to: the API's OIDC callback answers with a 303 to
 * /sso/callback#status=signed-in, #mfaToken=… or #error=CODE (OIDC_CALLBACK_REDIRECT=true).
 * The fragment never reaches a server. It is read once into state, then removed from the
 * address bar with a replace, so the challenge isn't left in history or a bookmark.
 *
 * Outside both guards: the page decides for itself. It loads nothing from other sites, so the
 * address isn't sent anywhere as a referrer.
 */
export const Route = createFileRoute("/sso/callback")({
  component: SsoCallbackPage,
});

function SsoCallbackPage() {
  const hash = useLocation({ select: (location) => location.hash });
  // Parsing is pure, so React's development double-call of the initializer is harmless.
  const [outcome] = useState(() => parseSsoFragment(hash));
  const navigate = useNavigate();
  useEffect(() => {
    if (hash === "") return;
    // No `hash` option: the new location has none.
    void navigate({ to: ".", search: {}, replace: true });
  }, [hash, navigate]);

  switch (outcome.kind) {
    case "signed-in":
      return <FinishSignIn />;
    case "mfa":
      return <SecondStep mfaToken={outcome.mfaToken} />;
    case "error":
      return <Navigate to="/login" search={{ ssoError: outcome.code }} replace />;
    case "none":
      // A reload or a bookmark: the sign-in page sends a signed-in user on into the app.
      return <Navigate to="/login" replace />;
  }
}

/** Into the app, once, as soon as there is a session. */
function useContinueWhenSignedIn() {
  const status = useSessionState().status;
  const navigate = useNavigate();
  // The return path is read (and removed) once: a ref, as effects run twice in development.
  const left = useRef(false);
  useEffect(() => {
    if (status !== "signed-in" || left.current) return;
    left.current = true;
    void navigate({ href: takeSsoReturnTo(), replace: true });
  }, [status, navigate]);
}

/** The API set the refresh cookie: one refresh turns it into a session, as on a page load. */
function FinishSignIn() {
  const { session } = Route.useRouteContext();
  const state = useSessionState();
  useContinueWhenSignedIn();
  useDocumentTitle("Signing in");
  useEffect(() => {
    void session.boot();
  }, [session]);

  if (state.status === "signed-out") {
    return <Navigate to="/login" search={{ ssoError: SSO_NO_SESSION }} replace />;
  }
  return (
    <AuthLayout>
      {state.status === "unknown" && state.bootError ? (
        <ErrorState
          as="page"
          error={state.bootError}
          onRetry={() => {
            void session.boot();
          }}
        />
      ) : (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Signing you in…
        </div>
      )}
    </AuthLayout>
  );
}

/** The account has two-step verification: the same step as after a password. */
function SecondStep({ mfaToken }: { mfaToken: string }) {
  const navigate = useNavigate();
  const [email] = useState(() => readChallengeEmail(mfaToken));
  useContinueWhenSignedIn();

  return (
    <AuthLayout>
      <AuthPage
        title="Two-step verification"
        description={
          email ? (
            <>
              Signing in as <span className="font-medium text-foreground">{email}</span>.
            </>
          ) : (
            "Enter the code from your authenticator app to finish signing in."
          )
        }
      >
        <MfaForm
          mfaToken={mfaToken}
          onRestart={(code) => {
            void navigate({
              to: "/login",
              search: code === null ? {} : { ssoError: code },
              replace: true,
            });
          }}
        />
      </AuthPage>
    </AuthLayout>
  );
}
