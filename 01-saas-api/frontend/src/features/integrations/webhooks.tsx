import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { SecretDialog } from "@/components/secret-dialog";
import { ErrorState } from "@/components/states/error-state";
import { notifyFailure, problemSentence, showToast } from "@/components/states/notify-problem";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { Webhook } from "@/lib/api/responses";

import { DeliveriesSheet } from "./deliveries-sheet";
import { WebhookDialog } from "./webhook-dialog";
import { eventLabel } from "./webhook-url";
import { useDeleteWebhook, useRotateSecret, useUpdateWebhook, useWebhooks } from "./webhooks-api";

/** The API pauses a webhook after this many failed deliveries in a row. */
const BREAKER = 10;

type Confirm = { kind: "rotate" | "delete"; webhook: Webhook };

export function Webhooks({ workspaceId }: { workspaceId: string }) {
  const webhooks = useWebhooks(workspaceId);
  // The signing secret just made or rotated: component state only, dropped on "Done".
  const [secret, setSecret] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ webhook: Webhook | null } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [inspecting, setInspecting] = useState<Webhook | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where focus goes back after a dialog: the button or menu that opened it, if it's still there.
  // After a delete the opener's row is on its way out (the refetched list reaches React a tick
  // later), so the caller says so and focus goes to the heading instead.
  const opener = useRef<string | null>(null);
  const restoreFocus = ({ openerGone = false }: { openerGone?: boolean } = {}) => {
    const target = opener.current && !openerGone ? document.getElementById(opener.current) : null;
    (target ?? heading.current)?.focus();
  };

  const pause = useUpdateWebhook(workspaceId, {
    onSuccess: ({ isActive }) => {
      showToast((toast) => toast.success(isActive ? "Webhook resumed" : "Webhook paused"));
    },
    onError: (error) => {
      notifyFailure("Couldn't change the webhook", error);
    },
  });
  const rows = webhooks.data?.pages.flatMap((page) => page.subscriptions) ?? [];

  return (
    <section aria-labelledby="webhooks-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id="webhooks-heading"
            ref={heading}
            tabIndex={-1}
            className="rounded-sm text-base font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            Webhooks
          </h2>
          <p className="text-sm text-muted-foreground">
            Tell another app when tasks or projects change in this workspace.
          </p>
        </div>
        <Button
          id="webhook-new"
          onClick={() => {
            opener.current = "webhook-new";
            setEditing({ webhook: null });
          }}
        >
          <PlusIcon data-icon="inline-start" />
          New webhook
        </Button>
      </div>

      {webhooks.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : webhooks.isError ? (
        <ErrorState error={webhooks.error} onRetry={() => void webhooks.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>No webhooks</EmptyTitle>
            <EmptyDescription>
              Add one to send task and project changes to a URL you choose.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul aria-label="Webhooks" className="divide-y rounded-lg border">
          {rows.map((webhook) => (
            <WebhookRow
              key={webhook.id}
              webhook={webhook}
              pausing={pause.isPending && pause.variables.id === webhook.id}
              onAction={(action) => {
                opener.current = `webhook-menu-${webhook.id}`;
                if (action === "deliveries") {
                  opener.current = `webhook-deliveries-${webhook.id}`;
                  setInspecting(webhook);
                } else if (action === "edit") setEditing({ webhook });
                else if (action === "pause" || action === "resume") {
                  pause.mutate({ id: webhook.id, changes: { isActive: action === "resume" } });
                } else setConfirm({ kind: action, webhook });
              }}
            />
          ))}
        </ul>
      )}
      {webhooks.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={webhooks.isFetchingNextPage}
          onClick={() => void webhooks.fetchNextPage()}
        >
          {webhooks.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Load more
        </Button>
      )}

      <WebhookDialog
        workspaceId={workspaceId}
        open={!!editing}
        webhook={editing?.webhook ?? null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        reveal={setSecret}
        restoreFocus={restoreFocus}
      />
      <ConfirmDialog
        workspaceId={workspaceId}
        confirm={confirm}
        reveal={setSecret}
        onClose={() => {
          setConfirm(null);
        }}
        restoreFocus={restoreFocus}
      />
      <SecretDialog
        secret={secret}
        title="Copy the signing secret"
        label="secret"
        description="Your receiver uses it to check the X-Webhook-Signature header on each delivery. This is the only time it's shown."
        onDone={() => {
          setSecret(null);
        }}
        restoreFocus={restoreFocus}
      />
      <DeliveriesSheet
        workspaceId={workspaceId}
        webhook={inspecting}
        onClose={() => {
          setInspecting(null);
        }}
      />
    </section>
  );
}

type Action = "deliveries" | "edit" | "pause" | "resume" | "rotate" | "delete";

function WebhookRow({
  webhook,
  pausing,
  onAction,
}: {
  webhook: Webhook;
  pausing: boolean;
  onAction: (action: Action) => void;
}) {
  const failures = webhook.consecutiveFailures;
  const tripped = !webhook.isActive && failures >= BREAKER;
  return (
    // Actions under the URL on small screens: beside it, a long URL gets a sliver of width.
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 font-mono text-sm wrap-anywhere">{webhook.url}</span>
          {webhook.isActive ? (
            <Badge className="bg-success-subtle text-success-text">Active</Badge>
          ) : (
            <Badge variant="outline">Paused</Badge>
          )}
        </div>
        <p className="text-sm break-words text-muted-foreground">
          {webhook.events.map(eventLabel).join(", ")}
        </p>
        {tripped ? (
          <p className="text-sm text-warning-text">
            Paused after {failures} failed deliveries in a row. Check the deliveries, fix the
            receiver, then resume.
          </p>
        ) : (
          failures > 0 && (
            <p className="text-sm text-warning-text">
              The last {failures === 1 ? "delivery" : `${failures} deliveries`} failed. It pauses
              after {BREAKER} in a row.
            </p>
          )
        )}
      </div>
      <div className="flex items-center gap-2 self-end sm:self-start">
        <Button
          id={`webhook-deliveries-${webhook.id}`}
          variant="outline"
          size="sm"
          aria-label={`Deliveries to ${webhook.url}`}
          onClick={() => {
            onAction("deliveries");
          }}
        >
          Deliveries
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              id={`webhook-menu-${webhook.id}`}
              variant="ghost"
              size="icon-sm"
              aria-label={`More actions for ${webhook.url}`}
              pending={pausing}
            >
              {pausing ? <Spinner /> : <MoreHorizontalIcon />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                onAction("edit");
              }}
            >
              Edit…
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                onAction(webhook.isActive ? "pause" : "resume");
              }}
            >
              {webhook.isActive ? "Pause" : "Resume"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                onAction("rotate");
              }}
            >
              Rotate signing secret…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                onAction("delete");
              }}
            >
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function ConfirmDialog({
  workspaceId,
  confirm,
  reveal,
  onClose,
  restoreFocus,
}: {
  workspaceId: string;
  confirm: Confirm | null;
  reveal: (secret: string) => void;
  onClose: () => void;
  restoreFocus: (options?: { openerGone?: boolean }) => void;
}) {
  // After a rotate, the secret dialog takes focus; it restores it when it closes.
  const handedOff = useRef(false);
  const deleted = useRef(false);
  const rotate = useRotateSecret(workspaceId, reveal, {
    onSuccess: () => {
      handedOff.current = true;
      onClose();
    },
  });
  const remove = useDeleteWebhook(workspaceId, {
    onSuccess: () => {
      deleted.current = true;
      onClose();
      showToast((toast) => toast.success("Webhook deleted"));
    },
  });
  const mutation = confirm?.kind === "rotate" ? rotate : remove;
  const copy =
    confirm?.kind === "rotate"
      ? {
          title: "Rotate the signing secret?",
          body: "The current secret stops working at once: deliveries from now on are signed with the new one. Update your receiver right after.",
          action: "Rotate secret",
        }
      : {
          title: "Delete this webhook?",
          body: "Docket stops sending events to it, and its delivery log goes too.",
          action: "Delete webhook",
        };

  return (
    <AlertDialog
      open={!!confirm}
      onOpenChange={(open) => {
        if (open || mutation.isPending) return;
        rotate.reset();
        remove.reset();
        onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (handedOff.current) handedOff.current = false;
          else restoreFocus({ openerGone: deleted.current });
          deleted.current = false;
        }}
      >
        {confirm && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{copy.title}</AlertDialogTitle>
              <AlertDialogDescription>
                <span className="block font-mono text-xs wrap-anywhere">{confirm.webhook.url}</span>
                <span className="mt-2 block">{copy.body}</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <FormRootError
              error={
                mutation.error
                  ? { type: "problem", message: problemSentence(mutation.error) }
                  : undefined
              }
              problem={mutation.error ?? undefined}
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
              <Button
                variant={confirm.kind === "delete" ? "destructive" : "default"}
                disabled={mutation.isPending}
                onClick={() => {
                  mutation.mutate(confirm.webhook);
                }}
              >
                {mutation.isPending && <Spinner data-icon="inline-start" />}
                {copy.action}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
