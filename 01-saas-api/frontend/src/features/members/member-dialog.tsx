import { FormRootError } from "@/components/forms/form-root-error";
import { problemSentence } from "@/components/states/notify-problem";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ApiProblem } from "@/lib/api/problem";
import type { WorkspaceMember, WorkspaceRole } from "@/lib/api/responses";
import { ROLE_LABEL } from "@/features/workspaces/permissions";

/** A member action that needs a second look, or that the rules don't allow. */
export type PendingAction =
  | { kind: "role"; member: WorkspaceMember; role: WorkspaceRole }
  | { kind: "remove"; member: WorkspaceMember }
  | { kind: "transfer"; member: WorkspaceMember };

export const LAST_OWNER_MESSAGE =
  "You're the only owner. Make someone else an owner, or transfer ownership to them, first.";

/**
 * Confirms an action, or explains why it can't happen: the only owner can't lower their own
 * role or leave (the server refuses with LAST_OWNER_REQUIRED, so say so before trying).
 */
export function MemberDialog({
  action,
  workspaceName,
  meId,
  soleOwner,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  action: PendingAction | null;
  workspaceName: string;
  meId: string | undefined;
  /** The signed-in user is the workspace's only owner. */
  soleOwner: boolean;
  pending: boolean;
  error: ApiProblem | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const copy = action
    ? describe(action, action.member.userId === meId, soleOwner, workspaceName)
    : null;
  return (
    <AlertDialog
      open={!!action}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        {copy && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">{copy.title}</AlertDialogTitle>
              <AlertDialogDescription>{copy.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <FormRootError
              error={
                error
                  ? {
                      type: error.code === "LAST_OWNER_REQUIRED" ? "known" : "problem",
                      message:
                        error.code === "LAST_OWNER_REQUIRED"
                          ? LAST_OWNER_MESSAGE
                          : problemSentence(error),
                    }
                  : undefined
              }
              problem={error ?? undefined}
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>
                {copy.confirm ? "Cancel" : "OK"}
              </AlertDialogCancel>
              {copy.confirm && (
                <Button
                  variant={copy.destructive ? "destructive" : "default"}
                  disabled={pending}
                  onClick={onConfirm}
                >
                  {pending && <Spinner data-icon="inline-start" />}
                  {copy.confirm}
                </Button>
              )}
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function describe(
  action: PendingAction,
  self: boolean,
  soleOwner: boolean,
  workspace: string,
): { title: string; body: string; confirm?: string; destructive?: boolean } {
  const name = action.member.fullName;
  if (action.kind === "remove") {
    if (self && soleOwner) {
      return { title: "You can't leave yet", body: LAST_OWNER_MESSAGE };
    }
    return self
      ? {
          title: `Leave ${workspace}?`,
          body: "You'll lose access to its projects and tasks right away, and your access tokens for it stop working. Someone would have to invite you again.",
          confirm: "Leave workspace",
          destructive: true,
        }
      : {
          title: `Remove ${name}?`,
          body: `${name} loses access to ${workspace}'s projects and tasks right away, and their access tokens for it stop working. You can invite them again later.`,
          confirm: "Remove member",
          destructive: true,
        };
  }
  if (action.kind === "transfer") {
    return {
      title: `Make ${name} the owner?`,
      body: `${name} becomes an owner and you become an admin. You'll no longer be able to change roles, remove members or delete the workspace, unless an owner makes you one again.`,
      confirm: "Transfer ownership",
    };
  }
  const role = ROLE_LABEL[action.role].toLowerCase();
  if (self) {
    if (soleOwner) return { title: "You can't change your role yet", body: LAST_OWNER_MESSAGE };
    return {
      title: `Make yourself ${article(role)} ${role}?`,
      body: "You'll no longer be able to change roles, remove members or transfer ownership. Only another owner could make you an owner again.",
      confirm: `Become ${article(role)} ${role}`,
      destructive: true,
    };
  }
  return {
    title: `Make ${name} an owner?`,
    body: `Owners can change anyone's role, remove members (other owners too) and delete the workspace.`,
    confirm: "Make owner",
  };
}

function article(word: string) {
  return /^[aeiou]/.test(word) ? "an" : "a";
}
