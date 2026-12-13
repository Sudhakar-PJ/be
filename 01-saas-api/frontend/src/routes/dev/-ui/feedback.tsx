import { CircleAlertIcon, InboxIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

import { Row, Section } from "./section";

const CORRELATION_ID = "0190c7e0-8a72-7888-ac3f-b9d1a34d6ca0";

export function Feedback() {
  return (
    <>
      <Section id="alerts" title="Alerts">
        <Alert className="max-w-xl">
          <AlertTitle>This workspace requires two-factor authentication</AlertTitle>
          <AlertDescription>
            Set up an authenticator app to keep working in Harbor Labs.
          </AlertDescription>
        </Alert>
        <Alert variant="destructive" className="max-w-xl">
          <CircleAlertIcon />
          <AlertTitle>Webhook deliveries are failing</AlertTitle>
          <AlertDescription>
            The last 5 deliveries to hooks.harborlabs.dev returned 503. Check the endpoint, then
            retry.
          </AlertDescription>
        </Alert>
      </Section>
      <Section id="toasts" title="Toasts">
        <Row label="Kinds">
          <Button variant="outline" onClick={() => toast.success("Task API-157 created")}>
            Success
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast.error("Couldn't save the task", {
                description: (
                  <>
                    Try again. If it keeps failing, send us this ID:
                    <span className="mt-1 block font-mono text-xs break-all">{CORRELATION_ID}</span>
                  </>
                ),
                action: {
                  label: "Copy details",
                  onClick: () => void navigator.clipboard.writeText(CORRELATION_ID),
                },
              })
            }
          >
            Error with correlation ID
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast("Task API-142 deleted", {
                action: { label: "Undo", onClick: () => toast.success("Task API-142 restored") },
              })
            }
          >
            Delete with undo
          </Button>
        </Row>
      </Section>
      <Section id="loading" title="Loading">
        <Row label="Skeleton rows">
          <div className="flex w-full max-w-xl flex-col gap-2" aria-hidden>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        </Row>
        <Row label="Spinner (inline only)">
          <span className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading more tasks…
          </span>
        </Row>
      </Section>
      <Section id="empty" title="Empty state">
        <Empty className="max-w-xl border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>No tasks in this project yet</EmptyTitle>
            <EmptyDescription>Tasks you create in Platform API show up here.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button>
              <PlusIcon data-icon="inline-start" />
              Create task
            </Button>
          </EmptyContent>
        </Empty>
      </Section>
    </>
  );
}
