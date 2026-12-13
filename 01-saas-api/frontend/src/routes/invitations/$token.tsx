import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { ErrorState } from "@/components/states/error-state";
import { problemSentence, showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useMe, type Me } from "@/features/account/me";
import { AuthLayout, AuthPage } from "@/features/auth/auth-page";
import { ResendVerificationButton } from "@/features/auth/resend-verification";
import { useAcceptInvitation, useInvitationPreview } from "@/features/invitations/api";
import { rememberWorkspace } from "@/features/workspaces/last-workspace";
import { ROLE_LABEL } from "@/features/workspaces/permissions";
import { useSessionState } from "@/hooks/use-session-state";
import { isApiProblem } from "@/lib/api/problem";
import { qk } from "@/lib/api/query-keys";
import type { InvitationPreview } from "@/lib/api/responses";

/*
 * The link in an invitation email. Signed in or not, so it sits outside both guards.
 * The token stays in the path through sign-in, sign-up and email confirmation (the return URL
 * carries it), because the user may need several visits; joining replaces this history entry.
 * The page loads nothing from other sites, so the address isn't sent anywhere as a referrer.
 */
export const Route = createFileRoute("/invitations/$token")({
  beforeLoad: ({ context }) => context.session.boot(),
  component: InvitationPage,
});

function InvitationPage() {
  const { token } = Route.useParams();
  return (
    <AuthLayout>
      <Invitation key={token} token={token} />
    </AuthLayout>
  );
}

type Refusal = "unverified" | "mismatch" | "used" | "invalid";

function Invitation({ token }: { token: string }) {
  const preview = useInvitationPreview(token);
  const signedIn = useSessionState().status === "signed-in";
  // Refetched on focus: the user confirms their email in another tab, then comes back here.
  const me = useMe({ refetchOnFocus: true });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const returnTo = `/invitations/${encodeURIComponent(token)}`;

  const accept = useAcceptInvitation({
    onSuccess: async (joined) => {
      // The workspace guard checks membership against this list.
      await queryClient.invalidateQueries({ queryKey: qk.workspaces() });
      rememberWorkspace(joined.tenantId);
      showToast((toast) => toast.success(`You're in ${joined.tenantName}`));
      await navigate({
        to: "/w/$workspaceId",
        params: { workspaceId: joined.tenantId },
        replace: true,
      });
    },
    onError: (error) => {
      switch (error.code) {
        case "EMAIL_NOT_VERIFIED":
          // Confirmed in the server's eyes or not, this page now asks for it.
          queryClient.setQueryData<Me>(qk.me(), (old) => old && { ...old, isVerified: false });
          setRefusal("unverified");
          break;
        case "INVITATION_EMAIL_MISMATCH":
          setRefusal("mismatch");
          break;
        case "INVITATION_ALREADY_USED":
          setRefusal("used");
          break;
        case "INVALID_INVITATION":
          setRefusal("invalid");
          break;
        default:
        // Shown under the button.
      }
    },
  });

  if (refusal === "used") return <AlreadyUsed signedIn={signedIn} />;
  if (
    refusal === "invalid" ||
    (isApiProblem(preview.error) && preview.error.code === "INVALID_INVITATION")
  ) {
    return <Unusable signedIn={signedIn} />;
  }
  if (preview.isError) {
    return (
      <ErrorState
        as="page"
        error={preview.error}
        onRetry={() => {
          void preview.refetch();
        }}
      />
    );
  }
  if (preview.isPending) return <Loading>Loading the invitation…</Loading>;
  const invitation = preview.data;

  if (!signedIn) return <SignedOut invitation={invitation} returnTo={returnTo} />;
  if (refusal === "mismatch") return <Mismatch email={me.data?.email} returnTo={returnTo} />;
  if (me.isPending) return <Loading>Loading your account…</Loading>;
  if (me.data && !me.data.isVerified) {
    return (
      <Unverified
        invitation={invitation}
        email={me.data.email}
        checking={me.isFetching}
        onCheck={() => {
          void me.refetch();
        }}
      />
    );
  }

  const failed = accept.isError && refusal === null ? accept.error : null;
  return (
    <AuthPage
      title={`Join ${invitation.tenantName}`}
      description={
        me.data && (
          <>
            Signed in as{" "}
            <span className="font-medium break-words text-foreground">{me.data.email}</span>.
          </>
        )
      }
      footer={<SwitchAccount returnTo={returnTo}>Use another account</SwitchAccount>}
    >
      <Details invitation={invitation} />
      <FormRootError
        error={failed ? { type: "problem", message: problemSentence(failed) } : undefined}
        problem={failed}
      />
      <Button
        className="self-start"
        disabled={accept.isPending}
        onClick={() => {
          setRefusal(null);
          accept.mutate({ token });
        }}
      >
        {accept.isPending && <Spinner data-icon="inline-start" />}
        Join workspace
      </Button>
    </AuthPage>
  );
}

function SignedOut({ invitation, returnTo }: { invitation: InvitationPreview; returnTo: string }) {
  return (
    <AuthPage
      title={`Join ${invitation.tenantName} on Docket`}
      description={
        invitation.inviterName
          ? `${invitation.inviterName} invited you to work together in Docket.`
          : "You've been invited to work together in Docket."
      }
    >
      <Details invitation={invitation} />
      <p className="text-sm text-muted-foreground">
        Sign in or create an account with the email address this invitation was sent to.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link to="/signup" search={{ returnTo }}>
            Create account
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/login" search={{ returnTo }}>
            Sign in
          </Link>
        </Button>
      </div>
    </AuthPage>
  );
}

function Unverified({
  invitation,
  email,
  checking,
  onCheck,
}: {
  invitation: InvitationPreview;
  email: string;
  checking: boolean;
  onCheck: () => void;
}) {
  return (
    <AuthPage
      title="Confirm your email to join"
      description={
        <>
          Joining {invitation.tenantName} needs a confirmed email address. We sent a link to{" "}
          <span className="font-medium break-words text-foreground">{email}</span>: open it, then
          come back to this page.
        </>
      }
    >
      <Details invitation={invitation} />
      <Button className="self-start" disabled={checking} onClick={onCheck}>
        {checking && <Spinner data-icon="inline-start" />}
        I've confirmed it
      </Button>
      <div className="flex flex-col gap-2 border-t pt-4">
        <p className="text-sm text-muted-foreground">Can't find the email?</p>
        <ResendVerificationButton variant="outline" />
      </div>
    </AuthPage>
  );
}

function Mismatch({ email, returnTo }: { email: string | undefined; returnTo: string }) {
  return (
    <AuthPage
      title="This invitation is for someone else"
      description={
        <>
          It was sent to a different email address than{" "}
          {email ? (
            <span className="font-medium break-words text-foreground">{email}</span>
          ) : (
            "yours"
          )}
          . Sign in with the address the invitation was sent to.
        </>
      }
      footer={
        <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
          Continue to Docket
        </Link>
      }
    >
      <SwitchAccount returnTo={returnTo} asButton>
        Sign out and use another account
      </SwitchAccount>
    </AuthPage>
  );
}

/** Signs out, then back to sign-in with this invitation as the return URL. */
function SwitchAccount({
  returnTo,
  asButton = false,
  children,
}: {
  returnTo: string;
  asButton?: boolean;
  children: string;
}) {
  const { session } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const onClick = () => {
    setPending(true);
    void session.logout().then(() => navigate({ to: "/login", search: { returnTo } }));
  };
  if (asButton) {
    return (
      <Button className="self-start" disabled={pending} onClick={onClick}>
        {pending && <Spinner data-icon="inline-start" />}
        {children}
      </Button>
    );
  }
  return (
    <>
      Not the right account?{" "}
      <button
        type="button"
        disabled={pending}
        onClick={onClick}
        className="font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50"
      >
        {children}
      </button>
    </>
  );
}

function Unusable({ signedIn }: { signedIn: boolean }) {
  return (
    <AuthPage
      title="This invitation can't be used"
      description="Invitations work once and expire after 7 days, and an admin can withdraw one. Ask the person who invited you to send a new invitation."
    >
      <ContinueButton signedIn={signedIn} />
    </AuthPage>
  );
}

function AlreadyUsed({ signedIn }: { signedIn: boolean }) {
  return (
    <AuthPage
      title="This invitation has already been used"
      description="If you accepted it, the workspace is already in your list. If not, ask the person who invited you to send a new invitation."
    >
      <ContinueButton signedIn={signedIn} />
    </AuthPage>
  );
}

function ContinueButton({ signedIn }: { signedIn: boolean }) {
  return (
    <Button asChild className="self-start">
      {signedIn ? <Link to="/">Continue to Docket</Link> : <Link to="/login">Sign in</Link>}
    </Button>
  );
}

const expiry = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Details({ invitation }: { invitation: InvitationPreview }) {
  const { tenantName, role, inviterName, expiresAt } = invitation;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-md border px-4 py-3 text-sm">
      <dt className="text-muted-foreground">Workspace</dt>
      <dd className="font-medium break-words">{tenantName}</dd>
      <dt className="text-muted-foreground">Your role</dt>
      <dd>{ROLE_LABEL[role]}</dd>
      {inviterName && (
        <>
          <dt className="text-muted-foreground">Invited by</dt>
          <dd className="break-words">{inviterName}</dd>
        </>
      )}
      <dt className="text-muted-foreground">Expires</dt>
      <dd>
        <time dateTime={expiresAt} className="font-mono tabular-nums">
          {expiry.format(new Date(expiresAt))}
        </time>
      </dd>
    </dl>
  );
}

function Loading({ children }: { children: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      {children}
    </div>
  );
}
