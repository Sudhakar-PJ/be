import { createFileRoute, Link, redirect, useRouteContext } from "@tanstack/react-router";
import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

type Requirement = "mfa-setup" | "mfa" | "sso" | "sso-domain";
const REQUIREMENTS: readonly Requirement[] = ["mfa-setup", "mfa", "sso", "sso-domain"];

const COPY: Record<Requirement, { title: string; body: string; signOut: boolean }> = {
  "mfa-setup": {
    title: "This workspace requires two-factor authentication",
    body: "Set up an authenticator app for your account to keep working in it. You can still use your other workspaces.",
    signOut: false,
  },
  mfa: {
    title: "Sign in again with two-factor authentication",
    body: "This workspace only accepts sessions that used your second factor. Sign out, then sign in again and enter your code.",
    signOut: true,
  },
  sso: {
    title: "This workspace requires single sign-on",
    body: "Sign out, then sign in with your company's identity provider to open it.",
    signOut: true,
  },
  "sso-domain": {
    title: "Your email domain isn't allowed in this workspace",
    body: "The workspace only accepts accounts from approved company domains. Ask a workspace admin to invite an approved address.",
    signOut: false,
  },
};

export const Route = createFileRoute("/_app/blocked")({
  // Every key, undefined when invalid: the router lays this over the raw URL params.
  validateSearch: (search: Record<string, unknown>): { requires?: Requirement | undefined } => ({
    requires: REQUIREMENTS.find((r) => r === search.requires),
  }),
  // beforeLoad sees the raw search params (validateSearch hasn't run yet), so check here too.
  beforeLoad: ({ search }) => {
    const requires = REQUIREMENTS.find((r) => r === (search as Record<string, unknown>).requires);
    if (!requires) throw redirect({ to: "/" });
    return { requires };
  },
  staticData: { title: "Workspace access" },
  component: Blocked,
});

function Blocked() {
  const { requires } = Route.useRouteContext();
  const { session } = useRouteContext({ from: "__root__" });
  const [signingOut, setSigningOut] = useState(false);
  const copy = COPY[requires];

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ShieldAlertIcon />
        </EmptyMedia>
        <EmptyTitle>
          <h2 className="text-base font-medium">{copy.title}</h2>
        </EmptyTitle>
        <EmptyDescription>{copy.body}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        {copy.signOut && (
          <Button
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true);
              void session.logout();
            }}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        )}
        <Button variant="outline" asChild>
          <Link to="/">Go to home</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
