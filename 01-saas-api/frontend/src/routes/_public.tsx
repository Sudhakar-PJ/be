import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { AuthLayout } from "@/features/auth/auth-page";
import { safeReturnTo } from "@/lib/safe-return-to";

// Pages for signed-out users. Signed in already (or in another tab): go where they wanted.
export const Route = createFileRoute("/_public")({
  beforeLoad: async ({ context, location }) => {
    await context.session.boot();
    if (context.session.getState().status === "signed-in") {
      const search = location.search as Record<string, unknown>;
      throw redirect({ href: safeReturnTo(search.returnTo) });
    }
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
