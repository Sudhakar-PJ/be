import { useQueryClient } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { SecretDialog } from "@/components/secret-dialog";
import { ErrorState } from "@/components/states/error-state";
import { problemSentence, showToast } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useMe } from "@/features/account/me";
import { useWorkspaceMembers } from "@/features/projects/api";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import { qk } from "@/lib/api/query-keys";
import type { Pat } from "@/lib/api/responses";

import { CreateTokenDialog } from "./create-token-dialog";
import { describeScopes } from "./scopes";
import { usePats, useRevokePat } from "./tokens-api";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const date = (iso: string) => day.format(new Date(iso));
const isPast = (iso: string | null) => iso !== null && new Date(iso).getTime() <= Date.now();

const POLICY_NOTE =
  "This workspace's owners allow only owners and admins to make access tokens. Your tokens keep working, and you can still revoke them.";

export function AccessTokens({ workspaceId }: { workspaceId: string }) {
  const pats = usePats(workspaceId);
  const members = useWorkspaceMembers(workspaceId);
  const meId = useMe().data?.id;
  // Owners and admins see everyone's tokens; members only their own (the API filters).
  const workspace = useCurrentWorkspace();
  const admin = !!workspace?.can.admin;
  const queryClient = useQueryClient();
  // Set when the API refused a create because of the policy, before the refetch says so.
  const [refused, setRefused] = useState(false);
  // Viewers can't make tokens (a token can't do more than its maker), only revoke their own.
  const canEdit = !!workspace?.can.edit;
  // Owners can keep tokens to owners and admins (the workspace's security policy).
  const membersBlocked = canEdit && !admin && (!workspace.membersCanCreateTokens || refused);
  const canCreate = canEdit && !membersBlocked;
  // The raw token of the one just created: component state only, dropped on "Done".
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Pat | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const ownerName = (userId: string) =>
    userId === meId
      ? "you"
      : (members.data?.find((m) => m.userId === userId)?.fullName ?? "a former member");
  const rows = pats.data?.pages.flatMap((page) => page.pats) ?? [];

  return (
    <section aria-labelledby="tokens-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id="tokens-heading"
            ref={heading}
            tabIndex={-1}
            className="rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            Access tokens
          </h2>
          <p className="text-sm text-muted-foreground">
            {admin
              ? "For scripts and other apps calling the API. Each acts as the person who made it."
              : "Your tokens, for scripts and other apps calling the API. A token can never do more than you can in this workspace."}
          </p>
        </div>
        {canCreate && (
          <CreateTokenDialog
            workspaceId={workspaceId}
            admin={admin}
            reveal={setSecret}
            onPolicyRefused={() => {
              setRefused(true);
              void queryClient.invalidateQueries({ queryKey: qk.workspaces() });
              // "New token" is gone; the cache reaches React on the next tick.
              setTimeout(() => heading.current?.focus());
            }}
          >
            <Button ref={newButton}>
              <PlusIcon data-icon="inline-start" />
              New token
            </Button>
          </CreateTokenDialog>
        )}
      </div>

      {membersBlocked && rows.length > 0 && (
        <p className="text-sm text-muted-foreground">{POLICY_NOTE}</p>
      )}
      {pats.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : pats.isError ? (
        <ErrorState error={pats.error} onRetry={() => void pats.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{admin ? "No access tokens" : "You have no access tokens"}</EmptyTitle>
            <EmptyDescription>
              {canCreate
                ? "Make one when a script or another app needs to reach this workspace."
                : membersBlocked
                  ? POLICY_NOTE
                  : "Viewers can't make access tokens. Ask an owner for a member role if a script needs one."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul aria-label="Access tokens" className="divide-y rounded-lg border">
          {rows.map((pat) => (
            <TokenRow
              key={pat.id}
              pat={pat}
              owner={admin ? ownerName(pat.userId) : null}
              onRevoke={() => {
                setRevoking(pat);
              }}
            />
          ))}
        </ul>
      )}
      {pats.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={pats.isFetchingNextPage}
          onClick={() => void pats.fetchNextPage()}
        >
          {pats.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Load more
        </Button>
      )}

      <SecretDialog
        secret={secret}
        title="Copy your new token"
        label="token"
        description="Use it as a Bearer token in the Authorization header. This is the only time it's shown: Docket keeps only a fingerprint of it."
        onDone={() => {
          setSecret(null);
        }}
        restoreFocus={() => newButton.current?.focus()}
      />
      <RevokeDialog
        workspaceId={workspaceId}
        pat={revoking}
        owner={revoking && admin ? ownerName(revoking.userId) : null}
        onClose={() => {
          setRevoking(null);
        }}
        focusAfter={() => heading.current?.focus()}
      />
    </section>
  );
}

function TokenRow({
  pat,
  owner,
  onRevoke,
}: {
  pat: Pat;
  /** Who made it; null on a member's own list. */
  owner: string | null;
  onRevoke: () => void;
}) {
  const revoked = pat.revokedAt !== null;
  const expired = !revoked && isPast(pat.expiresAt);
  const live = !revoked && !expired;
  return (
    <li className="flex items-start gap-3 p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={`min-w-0 text-sm font-medium break-words ${live ? "" : "text-muted-foreground"}`}
          >
            {pat.name}
          </span>
          <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">
            {pat.tokenPreview}
          </span>
          {revoked && <Badge variant="outline">Revoked</Badge>}
          {expired && <Badge variant="outline">Expired</Badge>}
        </div>
        <p className="text-sm break-words text-muted-foreground">
          {describeScopes(pat.scopes)}
          {owner !== null && ` · made by ${owner}`}
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">
          Created {date(pat.createdAt)} ·{" "}
          {pat.lastUsedAt ? `last used ${date(pat.lastUsedAt)}` : "never used"} ·{" "}
          {revoked && pat.revokedAt
            ? `revoked ${date(pat.revokedAt)}`
            : pat.expiresAt
              ? `${expired ? "expired" : "expires"} ${date(pat.expiresAt)}`
              : "never expires"}
        </p>
      </div>
      {!revoked && (
        <Button variant="outline" size="sm" aria-label={`Revoke ${pat.name}`} onClick={onRevoke}>
          Revoke
        </Button>
      )}
    </li>
  );
}

function RevokeDialog({
  workspaceId,
  pat,
  owner,
  onClose,
  focusAfter,
}: {
  workspaceId: string;
  pat: Pat | null;
  owner: string | null;
  onClose: () => void;
  focusAfter: () => void;
}) {
  const done = useRef(false);
  const revoke = useRevokePat(workspaceId, {
    onSuccess: (_, { name }) => {
      done.current = true;
      onClose();
      showToast((toast) => toast.success(`${name} revoked`));
    },
  });
  return (
    <AlertDialog
      open={!!pat}
      onOpenChange={(open) => {
        if (open || revoke.isPending) return;
        revoke.reset();
        onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // The row's Revoke button is gone.
          if (!done.current) return;
          done.current = false;
          event.preventDefault();
          focusAfter();
        }}
      >
        {pat && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">Revoke “{pat.name}”?</AlertDialogTitle>
              <AlertDialogDescription>
                {owner === null
                  ? "Anything using it stops working at once."
                  : `Anything using it, made by ${owner}, stops working at once.`}{" "}
                This can't be undone; make a new token if it's needed again.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FormRootError
              error={
                revoke.error
                  ? { type: "problem", message: problemSentence(revoke.error) }
                  : undefined
              }
              problem={revoke.error ?? undefined}
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={revoke.isPending}>Cancel</AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={revoke.isPending}
                onClick={() => {
                  revoke.mutate(pat);
                }}
              >
                {revoke.isPending && <Spinner data-icon="inline-start" />}
                Revoke token
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
