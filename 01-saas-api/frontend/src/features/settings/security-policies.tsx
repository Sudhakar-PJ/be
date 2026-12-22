import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import { showToast } from "@/components/states/notify-problem";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { CurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { components } from "@/lib/api/schema";
import { applyServerErrors } from "@/lib/forms";

import { useUpdateSecurityPolicy, type SecurityPolicyChange } from "./api";
import { parseDomains } from "./domains";

// The API's rule: labels of letters, digits and hyphens, at least one dot.
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const schema = z.object({
  enforce2fa: z.boolean(),
  ssoRequired: z.boolean(),
  domains: z.string().superRefine((text, ctx) => {
    const list = parseDomains(text);
    const bad = list.find((d) => !DOMAIN.test(d));
    if (bad) {
      ctx.addIssue({
        code: "custom",
        message: `“${bad}” isn't a domain. Use one like example.com`,
      });
    } else if (list.length > 50) {
      ctx.addIssue({ code: "custom", message: "Use 50 domains or fewer" });
    }
  }),
  membersCanCreateTokens: z.boolean(),
});
type Values = z.infer<typeof schema>;

/** Which rule of POLICY_WOULD_LOCK_YOU_OUT shut you out: the problem body's `reason`. */
type LockoutReason = NonNullable<components["schemas"]["ProblemDetails"]["reason"]>;
interface Lockout {
  detail: string;
  /** Undefined when the API didn't say: the message is shown alone. */
  reason: LockoutReason | undefined;
}

function lockoutReason(value: unknown): LockoutReason | undefined {
  return value === "2fa" || value === "sso" || value === "domain" ? value : undefined;
}

// The form keeps dirty values when another owner's change arrives; a reset of its own must not.
const FULL_RESET = { keepDirtyValues: false } as const;

/** Only what differs from the workspace: the API takes any subset. */
function changeFrom(workspace: CurrentWorkspace, values: Values): SecurityPolicyChange {
  const change: SecurityPolicyChange = {};
  if (values.enforce2fa !== workspace.enforce2fa) change.enforce2fa = values.enforce2fa;
  if (values.ssoRequired !== workspace.ssoRequired) change.ssoRequired = values.ssoRequired;
  const domains = parseDomains(values.domains);
  if (domains.join(",") !== workspace.allowedSsoDomains.join(",")) {
    change.allowedSsoDomains = domains;
  }
  if (values.membersCanCreateTokens !== workspace.membersCanCreateTokens) {
    change.membersCanCreateTokens = values.membersCanCreateTokens;
  }
  return change;
}

/** Owners change the policies; admins see them. */
export function SecurityPolicies({ workspace }: { workspace: CurrentWorkspace }) {
  return (
    <section aria-labelledby="security-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="security-heading" className="text-base font-semibold">
          Security
        </h2>
        <p className="text-sm text-muted-foreground">
          How people sign in to {workspace.name}, and who can make access tokens.
        </p>
      </div>
      {workspace.can.own ? (
        <PolicyForm workspace={workspace} />
      ) : (
        <>
          <PolicyList workspace={workspace} />
          <p className="text-xs text-muted-foreground">Only owners can change these.</p>
        </>
      )}
    </section>
  );
}

function PolicyList({ workspace }: { workspace: CurrentWorkspace }) {
  const rows = [
    {
      key: "2fa",
      label: "Two-step verification",
      on: workspace.enforce2fa,
      text: workspace.enforce2fa
        ? "Required: people without it set up can't open the workspace."
        : "Not required.",
    },
    {
      key: "sso",
      label: "Single sign-on",
      on: workspace.ssoRequired,
      text: workspace.ssoRequired
        ? workspace.allowedSsoDomains.length
          ? `Required, for email addresses at ${workspace.allowedSsoDomains.join(", ")}.`
          : "Required: people sign in with the company's identity provider."
        : "Not required: people can sign in with a password.",
    },
    {
      key: "tokens",
      label: "Access tokens for members",
      on: workspace.membersCanCreateTokens,
      text: workspace.membersCanCreateTokens
        ? "Members can create their own."
        : "Only owners and admins can create new ones.",
    },
  ];
  return (
    <dl className="divide-y rounded-lg border">
      {rows.map((row) => (
        <div key={row.key} className="flex flex-wrap items-start gap-x-3 gap-y-1 p-3">
          <dt className="min-w-0 flex-1 text-sm font-medium">{row.label}</dt>
          <dd className="contents">
            <Badge variant={row.on ? "default" : "outline"}>{row.on ? "On" : "Off"}</Badge>
            <p className="w-full text-sm break-words text-muted-foreground">{row.text}</p>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PolicyForm({ workspace }: { workspace: CurrentWorkspace }) {
  // The workspace object is rebuilt on every render; its policies are what matter.
  const { enforce2fa, ssoRequired, membersCanCreateTokens } = workspace;
  const domains = workspace.allowedSsoDomains.join(", ");
  const saved = useMemo<Values>(
    () => ({ enforce2fa, ssoRequired, domains, membersCanCreateTokens }),
    [enforce2fa, ssoRequired, domains, membersCanCreateTokens],
  );
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: saved,
    // Another owner's change arrives with the workspaces list; what's being edited stays.
    values: saved,
    resetOptions: { keepDirtyValues: true },
  });
  const [confirm, setConfirm] = useState<SecurityPolicyChange | null>(null);
  const [lockout, setLockout] = useState<Lockout | null>(null);
  const update = useUpdateSecurityPolicy(workspace.id, {
    onSuccess: () => {
      setConfirm(null);
      showToast((toast) => toast.success("Security settings saved"));
    },
    onError: (error) => {
      setConfirm(null);
      if (error.code === "POLICY_WOULD_LOCK_YOU_OUT") {
        const reason = lockoutReason(error.extensions.reason);
        setLockout({ detail: error.detail ?? "", reason });
        // The fix is in the form: take them to the list.
        if (reason === "domain") form.setFocus("domains");
        return;
      }
      // 422 on the list names one entry (`allowedSsoDomains.2`): show it on the domains field.
      const domainError = error.errors.find((e) => e.field.startsWith("body.allowedSsoDomains"));
      if (domainError) {
        form.setError(
          "domains",
          { type: "server", message: domainError.message },
          { shouldFocus: true },
        );
        return;
      }
      applyServerErrors(form, error);
    },
  });

  const save = (change: SecurityPolicyChange) => {
    setLockout(null);
    update.mutate(change, {
      onSuccess: () => {
        form.reset(form.getValues(), FULL_RESET);
      },
    });
  };

  const onSubmit = form.handleSubmit((values) => {
    const change = changeFrom(workspace, values);
    if (Object.keys(change).length === 0) {
      form.reset(saved, FULL_RESET);
      return;
    }
    // Turning on a sign-in rule can shut people out: say who first.
    if (change.enforce2fa === true || change.ssoRequired === true) {
      setConfirm(change);
      return;
    }
    save(change);
  });

  const sso = useWatch({ control: form.control, name: "ssoRequired" });
  const dirty = form.formState.isDirty;

  return (
    <form
      noValidate
      onSubmit={(event) => void onSubmit(event)}
      className="flex flex-col gap-4 rounded-lg border p-3"
    >
      <FieldGroup>
        <PolicyCheckbox
          form={form}
          name="enforce2fa"
          label="Require two-step verification"
          description="Everyone needs an authenticator app and signs in with it. People who haven't set one up can't open the workspace until they do."
        />
        <PolicyCheckbox
          form={form}
          name="ssoRequired"
          label="Require single sign-on"
          description="Everyone signs in with the company's identity provider instead of a password."
        />
        {sso && (
          <Controller
            name="domains"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined} className="sm:ps-7">
                <FieldLabel htmlFor="sso-domains">Allowed email domains</FieldLabel>
                <Input
                  {...field}
                  id="sso-domains"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="example.com, example.co.uk…"
                  aria-invalid={fieldState.invalid}
                  aria-describedby="sso-domains-hint"
                />
                <FieldDescription id="sso-domains-hint">
                  Separate them with commas. Leave empty to allow any address.
                </FieldDescription>
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        )}
        <PolicyCheckbox
          form={form}
          name="membersCanCreateTokens"
          label="Members can create access tokens"
          description="When this is off, only owners and admins can create new tokens. Tokens that already exist keep working until they're revoked or expire."
        />
      </FieldGroup>

      {lockout && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>This would lock you out, so nothing was saved</AlertTitle>
          <AlertDescription>
            <p>{lockout.detail}</p>
            {lockout.reason === "sso" && (
              <p>Sign out and back in with single sign-on, then try again.</p>
            )}
            {lockout.reason === "2fa" && (
              <p>
                <Link to="/account/security" className="underline underline-offset-4">
                  Set up two-step verification
                </Link>
                , sign out and back in with it, then try again.
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
      <FormRootError error={form.formState.errors.root?.server} problem={update.error} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" pending={update.isPending}>
          {update.isPending && <Spinner data-icon="inline-start" />}
          Save security settings
        </Button>
        {dirty && !update.isPending && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setLockout(null);
              form.reset(saved, FULL_RESET);
            }}
          >
            Discard changes
          </Button>
        )}
      </div>

      <ConfirmDialog
        workspaceName={workspace.name}
        change={confirm}
        pending={update.isPending}
        onCancel={() => {
          setConfirm(null);
        }}
        onConfirm={(change) => {
          save(change);
        }}
      />
      <UnsavedChangesGuard when={dirty} />
    </form>
  );
}

function PolicyCheckbox({
  form,
  name,
  label,
  description,
}: {
  form: UseFormReturn<Values>;
  name: "enforce2fa" | "ssoRequired" | "membersCanCreateTokens";
  label: string;
  description: string;
}) {
  const id = `policy-${name}`;
  return (
    <Controller
      name={name}
      control={form.control}
      render={({ field }) => (
        <Field orientation="horizontal">
          <Checkbox
            id={id}
            checked={field.value}
            onCheckedChange={(next) => {
              field.onChange(next === true);
            }}
          />
          <FieldContent>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <FieldDescription>{description}</FieldDescription>
          </FieldContent>
        </Field>
      )}
    />
  );
}

function ConfirmDialog({
  workspaceName,
  change,
  pending,
  onCancel,
  onConfirm,
}: {
  workspaceName: string;
  change: SecurityPolicyChange | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (change: SecurityPolicyChange) => void;
}) {
  const both = change?.enforce2fa === true && change.ssoRequired === true;
  const title = both
    ? "Require two-step verification and single sign-on?"
    : change?.enforce2fa
      ? "Require two-step verification?"
      : "Require single sign-on?";
  return (
    <AlertDialog
      open={!!change}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {change?.enforce2fa
              ? `Anyone in ${workspaceName} without an authenticator app is shut out until they set one up and sign in again with it.`
              : null}
            {both ? " " : null}
            {change?.ssoRequired
              ? `Anyone who signed in with a password is shut out of ${workspaceName} until they sign in with single sign-on. Access tokens of people with no single sign-on account stop working too.`
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            pending={pending}
            onClick={() => {
              if (change) onConfirm(change);
            }}
          >
            {pending && <Spinner data-icon="inline-start" />}
            Turn it on
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
