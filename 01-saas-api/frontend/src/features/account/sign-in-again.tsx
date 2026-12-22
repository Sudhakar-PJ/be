import { useNavigate, useRouteContext } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";

/**
 * REAUTH_REQUIRED for an account without a password (single sign-on): the API wants a
 * sign-in from the last 10 minutes. Signs out and comes back to `returnTo` after signing in.
 */
export function SignInAgain({ action, returnTo }: { action: string; returnTo: string }) {
  const { session } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  return (
    <div role="alert" className="flex flex-col gap-3 text-sm">
      <p>For your security, sign in again first, then {action} within 10 minutes.</p>
      <Button
        className="self-start"
        onClick={() => {
          void session.logout().then(() => navigate({ to: "/login", search: { returnTo } }));
        }}
      >
        Sign in again
      </Button>
    </div>
  );
}
