import { TriangleAlertIcon } from "lucide-react";

import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { SecurityEvent } from "@/lib/api/responses";

import { useSecurityEvents } from "./api";
import { describeDevice, describeEvent } from "./describe";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SecurityLog() {
  const events = useSecurityEvents();
  const rows = events.data?.pages.flatMap((page) => page.events) ?? [];
  return (
    <section aria-labelledby="log-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="log-heading" className="text-base font-semibold">
          Security log
        </h2>
        <p className="text-sm text-muted-foreground">
          Sign-ins and changes to your account, newest first. If you don't recognise one, change
          your password.
        </p>
      </div>
      {events.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : events.isError ? (
        <ErrorState error={events.error} onRetry={() => void events.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>Nothing yet</EmptyTitle>
            <EmptyDescription>Sign-ins and account changes will show up here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul aria-label="Security log" className="divide-y rounded-lg border">
          {rows.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ul>
      )}
      {events.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={events.isFetchingNextPage}
          onClick={() => void events.fetchNextPage()}
        >
          {events.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Load older
        </Button>
      )}
    </section>
  );
}

function EventRow({ event }: { event: SecurityEvent }) {
  const { label, warn } = describeEvent(event.eventType);
  const where = [describeDevice(event.userAgent), event.ipAddress].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex items-start gap-1.5 text-sm font-medium">
          {warn && (
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />
          )}
          {/* min-w-0: an unknown event type is one long word and must wrap. */}
          <span className="min-w-0 break-words">{label}</span>
        </p>
        {where && <span className="text-sm break-words text-muted-foreground">{where}</span>}
      </div>
      <time
        dateTime={event.createdAt}
        className="text-xs text-muted-foreground tabular-nums sm:shrink-0"
      >
        {when.format(new Date(event.createdAt))}
      </time>
    </li>
  );
}
