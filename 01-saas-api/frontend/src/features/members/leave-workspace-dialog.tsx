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
import { useMe } from "@/features/account/me";

import { useRemoveMember } from "./api";
import { useAfterLeaving } from "./use-after-leaving";

/**
 * Leaving, for anyone who isn't an owner (owners leave from the members page, which knows
 * whether they're the last one).
 */
export function LeaveWorkspaceDialog({
  workspaceId,
  workspaceName,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  workspaceName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const me = useMe();
  const afterLeaving = useAfterLeaving();
  const leave = useRemoveMember(workspaceId, {
    onSuccess: async () => {
      onOpenChange(false);
      await afterLeaving(workspaceId, workspaceName);
    },
  });
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (leave.isPending) return;
        if (!next) leave.reset();
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Leave {workspaceName}?</AlertDialogTitle>
          <AlertDialogDescription>
            You&apos;ll lose access to its projects and tasks right away, and your access tokens for
            it stop working. Someone would have to invite you again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FormRootError
          error={
            leave.error ? { type: "problem", message: problemSentence(leave.error) } : undefined
          }
          problem={leave.error ?? undefined}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={leave.isPending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={leave.isPending || !me.data}
            onClick={() => {
              if (me.data) leave.mutate({ userId: me.data.id, self: true });
            }}
          >
            {leave.isPending && <Spinner data-icon="inline-start" />}
            Leave workspace
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
