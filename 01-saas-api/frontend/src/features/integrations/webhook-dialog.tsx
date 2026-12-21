import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { WEBHOOK_EVENTS, type Webhook, type WebhookEvent } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { PUBLIC_URL, EVENT_LABEL, webhookUrlProblem } from "./webhook-url";
import {
  useCreateWebhook,
  useUpdateWebhook,
  type WebhookChanges,
  type WebhookInput,
} from "./webhooks-api";

const schema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "Enter the URL to send events to")
    .max(2048, "Use 2,048 characters or fewer")
    .superRefine((url, ctx) => {
      const problem = webhookUrlProblem(url);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, "Choose at least one event"),
});
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  // A private or internal address the client check didn't catch.
  WEBHOOK_URL_NOT_PUBLIC: { field: "url", message: PUBLIC_URL },
  INVALID_WEBHOOK_URL: {
    field: "url",
    message: "Enter a full address, like https://example.com/hook",
  },
  NOT_FOUND: { root: "This webhook was deleted. Close this and refresh the list." },
  // A retry after the reply was lost: the webhook exists, but its secret can't be sent again.
  IDEMPOTENT_REPLAY_SECRET_WITHHELD: {
    root: "The webhook was created, but the reply carrying its secret was lost. Close this, then rotate its secret from the list.",
  },
};

const SPECIFIC = WEBHOOK_EVENTS.filter((e) => e !== "*");

/** Create (webhook null) or edit. Controlled: opened from a button or a row's menu. */
export function WebhookDialog({
  workspaceId,
  open,
  webhook,
  onOpenChange,
  reveal,
  restoreFocus,
}: {
  workspaceId: string;
  open: boolean;
  webhook: Webhook | null;
  onOpenChange: (open: boolean) => void;
  /** Create only: receives the signing secret, shown once by the caller. */
  reveal: (secret: string) => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        // A stray click outside would lose what was typed: Esc, Cancel and × still close it.
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{webhook ? "Edit webhook" : "New webhook"}</DialogTitle>
          <DialogDescription>
            Docket sends a signed POST to this URL for each event, and retries failed deliveries.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <WebhookForm
            workspaceId={workspaceId}
            webhook={webhook}
            reveal={reveal}
            onDone={() => {
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function WebhookForm({
  workspaceId,
  webhook,
  reveal,
  onDone,
}: {
  workspaceId: string;
  webhook: Webhook | null;
  reveal: (secret: string) => void;
  onDone: () => void;
}) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      url: webhook?.url ?? "",
      events: webhook?.events.filter((e): e is WebhookEvent =>
        (WEBHOOK_EVENTS as readonly string[]).includes(e),
      ) ?? ["*"],
    },
  });
  const onError = (error: unknown) => {
    applyServerErrors(form, error, MESSAGES);
  };
  // The form is mounted per opening: one key per attempt to create a webhook.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const create = useCreateWebhook(workspaceId, reveal, { onSuccess: onDone, onError });
  const update = useUpdateWebhook(workspaceId, {
    onSuccess: () => {
      onDone();
      showToast((toast) => toast.success("Webhook saved"));
    },
    onError,
  });
  const pending = create.isPending || update.isPending;

  const onSubmit = form.handleSubmit((values) => {
    const input: WebhookInput = { url: values.url, events: values.events };
    if (!webhook) {
      create.mutate({ values: input, idempotencyKey });
      return;
    }
    const changes: WebhookChanges = {};
    if (values.url !== webhook.url) changes.url = values.url;
    if ([...values.events].sort().join() !== [...webhook.events].sort().join()) {
      changes.events = values.events;
    }
    if (Object.keys(changes).length === 0) onDone();
    else update.mutate({ id: webhook.id, changes });
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
      <FieldGroup>
        <Controller
          name="url"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="webhook-url">URL</FieldLabel>
              <Input
                {...field}
                id="webhook-url"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                maxLength={2048}
                placeholder="https://example.com/hooks/docket"
                aria-invalid={fieldState.invalid}
              />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="events"
          control={form.control}
          render={({ field, fieldState }) => {
            const all = field.value.includes("*");
            const toggle = (event: WebhookEvent, on: boolean) => {
              if (event === "*") field.onChange(on ? ["*"] : []);
              else
                field.onChange(
                  on ? [...field.value, event] : field.value.filter((e) => e !== event),
                );
            };
            return (
              <FieldSet data-invalid={fieldState.invalid || undefined}>
                <FieldLegend variant="label">Events</FieldLegend>
                <FieldDescription>All events includes ones Docket adds later.</FieldDescription>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["*", ...SPECIFIC] as WebhookEvent[]).map((event) => (
                    <Field
                      key={event}
                      orientation="horizontal"
                      data-disabled={(all && event !== "*") || undefined}
                    >
                      <Checkbox
                        id={`event-${event}`}
                        checked={all || field.value.includes(event)}
                        disabled={all && event !== "*"}
                        onCheckedChange={(next) => {
                          toggle(event, next === true);
                        }}
                      />
                      <FieldLabel htmlFor={`event-${event}`} className="font-normal">
                        {EVENT_LABEL[event]}
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
                <FieldError errors={[fieldState.error]} />
              </FieldSet>
            );
          }}
        />
      </FieldGroup>
      <FormRootError
        error={form.formState.errors.root?.server}
        problem={(create.error ?? update.error) || undefined}
      />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending && <Spinner data-icon="inline-start" />}
          {webhook ? "Save changes" : "Create webhook"}
        </Button>
      </DialogFooter>
    </form>
  );
}
