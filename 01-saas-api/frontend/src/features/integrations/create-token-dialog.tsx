import { zodResolver } from "@hookform/resolvers/zod";
import { useRef, useState, type ReactNode } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";

import { ACCESS_LABEL, tokenAreas, toScopes } from "./scopes";
import { useCreatePat } from "./tokens-api";

const EXPIRY = { "30": "30 days", "90": "90 days", "365": "1 year", never: "Never" } as const;
type Expiry = keyof typeof EXPIRY;

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

const access = z.enum(["none", "read", "write"]);
const schema = z
  .object({
    name: z.string().trim().min(1, "Enter a name").max(100, "Use 100 characters or fewer"),
    expiry: z.enum(["30", "90", "365", "never"]),
    full: z.boolean(),
    access: z.object({ tasks: access, projects: access, members: access, webhooks: access }),
  })
  .refine((v) => v.full || Object.values(v.access).some((a) => a !== "none"), {
    path: ["access"],
    error: "Give the token access to at least one area",
  });
type Values = z.infer<typeof schema>;

export function CreateTokenDialog({
  workspaceId,
  admin,
  reveal,
  onPolicyRefused,
  children,
}: {
  workspaceId: string;
  /** Owners and admins; members get only the areas their role can use. */
  admin: boolean;
  /** Receives the raw token: the caller shows it once. */
  reveal: (rawToken: string) => void;
  /**
   * After closing a dialog the API refused with MEMBER_TOKENS_DISABLED: the caller hides
   * "New token" (this dialog's trigger, so it also takes focus).
   */
  onPolicyRefused: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Told only once the dialog closes: hiding the trigger while open would close it unread.
  const refused = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && refused.current) onPolicyRefused();
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          // The trigger is going away: the caller moves focus.
          if (refused.current) event.preventDefault();
          refused.current = false;
        }}
        // A stray click outside would lose what was typed: Esc, Cancel and × still close it.
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>New access token</DialogTitle>
          <DialogDescription>
            A token acts as you, with your role in this workspace, limited to the access you give it
            here.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <CreateTokenForm
            workspaceId={workspaceId}
            admin={admin}
            reveal={reveal}
            onDone={() => {
              setOpen(false);
            }}
            onPolicyRefused={() => {
              refused.current = true;
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const MESSAGES: CodeMessages<Values> = {
  // A retry after the reply was lost: the token exists, but its value can't be sent again.
  IDEMPOTENT_REPLAY_SECRET_WITHHELD: {
    root: "The token was created, but the reply carrying it was lost, and it can't be shown again. Close this, revoke it in the list, then create another.",
  },
  // The workspace's policy changed since the page loaded.
  MEMBER_TOKENS_DISABLED: {
    root: "This workspace's owners allow only owners and admins to make access tokens. Ask one of them if a script needs access.",
  },
};

function CreateTokenForm({
  workspaceId,
  admin,
  reveal,
  onDone,
  onPolicyRefused,
}: {
  workspaceId: string;
  admin: boolean;
  reveal: (rawToken: string) => void;
  onDone: () => void;
  onPolicyRefused: () => void;
}) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      expiry: "90",
      full: false,
      access: { tasks: "read", projects: "read", members: "none", webhooks: "none" },
    },
  });
  const full = useWatch({ control: form.control, name: "full" });
  // The form is mounted per opening: one key per attempt to create a token.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const create = useCreatePat(workspaceId, reveal, {
    onSuccess: onDone,
    onError: (error) => {
      if (error.code === "MEMBER_TOKENS_DISABLED") onPolicyRefused();
      applyServerErrors(form, error, MESSAGES);
    },
  });

  const onSubmit = form.handleSubmit((values) => {
    create.mutate({
      values: {
        name: values.name,
        scopes: values.full ? ["*"] : toScopes(values.access),
        expiresAt: values.expiry === "never" ? null : daysFromNow(Number(values.expiry)),
      },
      idempotencyKey,
    });
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-6">
      <FieldGroup>
        <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
          <Controller
            name="name"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel htmlFor="token-name">Name</FieldLabel>
                <Input
                  {...field}
                  id="token-name"
                  autoComplete="off"
                  maxLength={100}
                  placeholder="CI deploy bot…"
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            name="expiry"
            control={form.control}
            render={({ field }) => (
              <Field>
                <FieldLabel htmlFor="token-expiry">Expires after</FieldLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="token-expiry" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(EXPIRY) as Expiry[]).map((key) => (
                      <SelectItem key={key} value={key}>
                        {EXPIRY[key]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          />
        </div>
        <Controller
          name="full"
          control={form.control}
          render={({ field }) => (
            <Field orientation="horizontal">
              <Checkbox
                id="token-full"
                checked={field.value}
                onCheckedChange={(next) => {
                  field.onChange(next === true);
                }}
              />
              <FieldContent>
                <FieldLabel htmlFor="token-full">Full access</FieldLabel>
                <FieldDescription>
                  Everything your role allows, including areas added later.
                </FieldDescription>
              </FieldContent>
            </Field>
          )}
        />
        {!full && <AccessFields form={form} admin={admin} />}
      </FieldGroup>
      <FormRootError error={form.formState.errors.root?.server} problem={create.error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending && <Spinner data-icon="inline-start" />}
          Create token
        </Button>
      </DialogFooter>
    </form>
  );
}

function AccessFields({
  form,
  admin,
}: {
  form: ReturnType<typeof useForm<Values>>;
  admin: boolean;
}) {
  const error = form.formState.errors.access?.root ?? form.formState.errors.access;
  const areas = tokenAreas(admin);
  return (
    <FieldSet data-invalid={error ? true : undefined}>
      <FieldLegend variant="label">Access</FieldLegend>
      <div className="flex flex-col divide-y rounded-lg border">
        {areas.map(({ key, label, levels }) => (
          <Controller
            key={key}
            name={`access.${key}`}
            control={form.control}
            render={({ field }) => (
              <Field orientation="horizontal" className="items-center px-3 py-2">
                <FieldLabel htmlFor={`token-${key}`} className="flex-1">
                  {label}
                </FieldLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id={`token-${key}`} className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {levels.map((level) => (
                      <SelectItem key={level} value={level}>
                        {ACCESS_LABEL[level]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          />
        ))}
      </div>
      <FieldError errors={[error]} />
    </FieldSet>
  );
}
