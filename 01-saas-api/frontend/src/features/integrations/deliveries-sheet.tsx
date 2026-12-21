import { ErrorState } from "@/components/states/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { Webhook, WebhookDelivery } from "@/lib/api/responses";

import { blockedAsPrivate, eventLabel } from "./webhook-url";
import { useDeliveries } from "./webhooks-api";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const millis = new Intl.NumberFormat(undefined, { style: "unit", unit: "millisecond" });

export function DeliveriesSheet({
  workspaceId,
  webhook,
  onClose,
}: {
  workspaceId: string;
  webhook: Webhook | null;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={!!webhook}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle>Deliveries</SheetTitle>
          <SheetDescription className="font-mono text-xs wrap-anywhere">
            {webhook?.url}
          </SheetDescription>
        </SheetHeader>
        {webhook && <DeliveryList workspaceId={workspaceId} webhookId={webhook.id} />}
      </SheetContent>
    </Sheet>
  );
}

function DeliveryList({ workspaceId, webhookId }: { workspaceId: string; webhookId: string }) {
  const deliveries = useDeliveries(workspaceId, webhookId);
  const rows = deliveries.data?.pages.flatMap((page) => page.deliveries) ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      {deliveries.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : deliveries.isError ? (
        <ErrorState error={deliveries.error} onRetry={() => void deliveries.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>No deliveries yet</EmptyTitle>
            <EmptyDescription>
              They show here once one of its events happens in this workspace.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul aria-label="Deliveries" className="divide-y rounded-lg border">
          {rows.map((delivery) => (
            <DeliveryRow key={delivery.id} delivery={delivery} />
          ))}
        </ul>
      )}
      {deliveries.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={deliveries.isFetchingNextPage}
          onClick={() => void deliveries.fetchNextPage()}
        >
          {deliveries.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Load more
        </Button>
      )}
    </div>
  );
}

function DeliveryRow({ delivery }: { delivery: WebhookDelivery }) {
  const status = delivery.responseStatus;
  const ok = status !== null && status >= 200 && status < 300;
  return (
    <li className="flex flex-col gap-1 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge
          className={
            ok
              ? "bg-success-subtle text-success-text"
              : "bg-destructive-subtle text-destructive-text"
          }
        >
          {/* The colour says delivered or failed: the words say it too. */}
          <span className="sr-only">{ok ? "Delivered, response" : "Failed, response"} </span>
          {status ?? "No response"}
        </Badge>
        <span className="text-sm font-medium">{eventLabel(delivery.event)}</span>
        {delivery.attemptNumber > 1 && (
          <span className="text-xs text-muted-foreground">attempt {delivery.attemptNumber}</span>
        )}
        <span className="ms-auto text-xs text-muted-foreground tabular-nums">
          {when.format(new Date(delivery.deliveredAt))} · {millis.format(delivery.durationMs)}
        </span>
      </div>
      {delivery.errorMessage && (
        <p className="text-sm break-words text-destructive-text">
          {blockedAsPrivate(delivery.errorMessage)
            ? "Not sent: the URL resolved to a private address. The URL must be public; point it at a server reachable from the internet."
            : delivery.errorMessage}
        </p>
      )}
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none">
          Payload
          <span className="sr-only">
            {" "}
            of {eventLabel(delivery.event)}, {when.format(new Date(delivery.deliveredAt))}
          </span>
        </summary>
        {/* Focusable: it scrolls, and keyboard users must be able to scroll it. */}
        <pre
          tabIndex={0}
          aria-label="Payload"
          className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs"
        >
          {JSON.stringify(delivery.payload, null, 2)}
        </pre>
      </details>
    </li>
  );
}
