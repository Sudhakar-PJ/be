import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { EllipsisIcon } from "lucide-react";
import { useRef, useState } from "react";

import { ErrorState } from "@/components/states/error-state";
import { notifyProblem, showToast } from "@/components/states/notify-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/account/me";
import { useWorkspaceMembers } from "@/features/projects/api";
import { forgetLastWorkspace } from "@/features/workspaces/last-workspace";
import { ROLE_LABEL } from "@/features/workspaces/permissions";
import type { CurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { ApiProblem } from "@/lib/api/problem";
import { forgetWorkspace, qk } from "@/lib/api/query-keys";
import { WORKSPACE_ROLES, type WorkspaceMember, type WorkspaceRole } from "@/lib/api/responses";

import { useChangeRole, useRemoveMember, useTransferOwnership } from "./api";
import { LAST_OWNER_MESSAGE, MemberDialog, type PendingAction } from "./member-dialog";

const joined = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * The workspace's members. Owners change roles, remove members and transfer ownership;
 * admins see the list.
 */
export function MembersList({ workspace }: { workspace: CurrentWorkspace }) {
  const workspaceId = workspace.id;
  const navigate = useNavigate();
  const { queryClient } = useRouteContext({ from: "__root__" });
  const members = useWorkspaceMembers(workspaceId);
  const meId = useMe().data?.id;
  const canManage = workspace.can.own;
  const [action, setAction] = useState<PendingAction | null>(null);
  const [error, setError] = useState<ApiProblem | null>(null);
  // The removed row took its menu button with it: focus lands on the list's heading instead.
  const headingRef = useRef<HTMLHeadingElement>(null);

  const owners = members.data?.filter((m) => m.role === "OWNER").length ?? 0;
  const soleOwner = workspace.role === "OWNER" && owners <= 1;
  const done = () => {
    setAction(null);
    setError(null);
  };
  // In a dialog the error shows there; a role picked from the list toasts.
  const failed = (problem: ApiProblem) => {
    void members.refetch();
    if (action) {
      setError(problem);
    } else if (problem.code === "LAST_OWNER_REQUIRED") {
      showToast((toast) => toast.error(LAST_OWNER_MESSAGE));
    } else {
      notifyProblem(problem);
    }
  };

  const changeRole = useChangeRole(workspaceId, {
    onSuccess: (_, { userId, role, self }) => {
      done();
      const name = self ? "You're" : `${nameOf(members.data, userId)} is`;
      showToast((toast) => toast.success(`${name} now ${withArticle(ROLE_LABEL[role])}`));
    },
    onError: failed,
  });
  const remove = useRemoveMember(workspaceId, {
    onSuccess: async (_, { userId, self }) => {
      done();
      if (self) {
        forgetWorkspace(queryClient, workspaceId);
        forgetLastWorkspace(workspaceId);
        await queryClient.invalidateQueries({ queryKey: qk.workspaces() });
        showToast((toast) => toast.success(`You left ${workspace.name}`));
        await navigate({ to: "/", replace: true });
        return;
      }
      headingRef.current?.focus();
      showToast((toast) => toast.success(`${nameOf(members.data, userId)} was removed`));
    },
    onError: failed,
  });
  const transfer = useTransferOwnership(workspaceId, {
    onSuccess: (_, { newOwnerId }) => {
      done();
      showToast((toast) =>
        toast.success(`${nameOf(members.data, newOwnerId)} is now an owner`, {
          description: "You're an admin now.",
        }),
      );
    },
    onError: failed,
  });
  const pending = changeRole.isPending || remove.isPending || transfer.isPending;

  const pickRole = (member: WorkspaceMember, role: WorkspaceRole) => {
    if (role === member.role) return;
    const self = member.userId === meId;
    // Lowering your own role, or making an owner, asks first; the rest happens at once.
    if (self || role === "OWNER") {
      setAction({ kind: "role", member, role });
    } else {
      changeRole.mutate({ userId: member.userId, role, self });
    }
  };
  const confirm = () => {
    if (!action) return;
    const self = action.member.userId === meId;
    if (action.kind === "role")
      changeRole.mutate({ userId: action.member.userId, role: action.role, self });
    if (action.kind === "remove") remove.mutate({ userId: action.member.userId, self });
    if (action.kind === "transfer") transfer.mutate({ newOwnerId: action.member.userId });
  };

  if (members.isError) {
    return <ErrorState error={members.error} onRetry={() => void members.refetch()} />;
  }

  return (
    <section aria-labelledby="members-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="members-heading"
          ref={headingRef}
          tabIndex={-1}
          className="rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          Members
          {members.data && (
            <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">
              {members.data.length}
            </span>
          )}
        </h2>
        {!canManage && (
          <p className="text-sm text-muted-foreground">
            Only owners can change roles or remove members.
          </p>
        )}
      </div>
      <ul className="divide-y rounded-lg border" aria-busy={members.isPending || undefined}>
        {members.isPending
          ? [0, 1, 2].map((i) => (
              <li key={i} className="flex h-14 items-center px-3">
                <Skeleton className="h-4 w-56 max-w-full" />
              </li>
            ))
          : members.data.map((member) => (
              <MemberRow
                key={member.userId}
                member={member}
                self={member.userId === meId}
                canManage={canManage}
                busy={pending}
                onRole={(role) => {
                  pickRole(member, role);
                }}
                onAction={(kind) => {
                  setAction({ kind, member });
                }}
              />
            ))}
      </ul>
      <MemberDialog
        action={action}
        workspaceName={workspace.name}
        meId={meId}
        soleOwner={soleOwner}
        pending={pending}
        error={error}
        onConfirm={confirm}
        onClose={done}
      />
    </section>
  );
}

function MemberRow({
  member,
  self,
  canManage,
  busy,
  onRole,
  onAction,
}: {
  member: WorkspaceMember;
  self: boolean;
  canManage: boolean;
  busy: boolean;
  onRole: (role: WorkspaceRole) => void;
  onAction: (kind: "remove" | "transfer") => void;
}) {
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium" title={member.fullName}>
            {member.fullName}
          </span>
          {self && <Badge variant="outline">You</Badge>}
        </span>
        <span className="truncate text-xs text-muted-foreground" title={member.email}>
          {member.email}
        </span>
      </div>
      <span className="hidden text-xs text-muted-foreground tabular-nums md:block">
        Joined {joined.format(new Date(member.createdAt))}
      </span>
      {canManage ? (
        <Select
          value={member.role}
          onValueChange={(next) => {
            // Not disabled while a change is saving: disabling would drop keyboard focus.
            if (!busy) onRole(next as WorkspaceRole);
          }}
        >
          <SelectTrigger className="w-28" aria-label={`Role of ${member.fullName}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WORKSPACE_ROLES.map((role) => (
              <SelectItem key={role} value={role}>
                {ROLE_LABEL[role]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Badge variant="secondary">{ROLE_LABEL[member.role]}</Badge>
      )}
      {canManage && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-disabled={busy || undefined}
              aria-label={`More actions for ${member.fullName}`}
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!self && member.role !== "OWNER" && (
              <DropdownMenuItem
                onSelect={() => {
                  onAction("transfer");
                }}
              >
                Transfer ownership
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                onAction("remove");
              }}
            >
              {self ? "Leave workspace" : "Remove from workspace"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

function nameOf(members: WorkspaceMember[] | undefined, userId: string): string {
  return members?.find((m) => m.userId === userId)?.fullName ?? "This member";
}

function withArticle(label: string): string {
  return `${/^[AEIOU]/.test(label) ? "an" : "a"} ${label.toLowerCase()}`;
}
