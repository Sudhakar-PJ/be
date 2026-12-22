import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { AuthLayout } from "@/features/auth/auth-page";
import { preloadSsoProviders } from "@/features/auth/sso";
import { safeReturnTo } from "@/lib/safe-return-to";

const SSO_PAGES = new Set(["/login", "/signup"]);

// Pages for signed-out users. Signed in already (or in another tab): go where they wanted.
export const Route = createFileRoute("/_public")({
  beforeLoad: async ({ context, location }) => {
    // The SSO buttons' list loads alongside the session check (see preloadSsoProviders).
    const ssoProviders = SSO_PAGES.has(location.pathname) ? preloadSsoProviders(context.api) : null;
    await context.session.boot();
    if (context.session.getState().status === "signed-in") {
      const search = location.search as Record<string, unknown>;
      throw redirect({ href: safeReturnTo(search.returnTo) });
    }
    await ssoProviders?.();
  },
  component: PublicLayout,
});

function PublicLayout() {
  return (
    <AuthLayout>
      <Outlet />
    </AuthLayout>
  );
}
