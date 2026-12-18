import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { CurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import { applyServerErrors } from "@/lib/forms";

import { useRenameWorkspace } from "./api";

const schema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Use at least 2 characters")
    .max(100, "Use 100 characters or fewer"),
});
type Values = z.infer<typeof schema>;

export function WorkspaceName({ workspace }: { workspace: CurrentWorkspace }) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: workspace.name },
  });
  const rename = useRenameWorkspace(workspace.id, {
    onSuccess: (_, { name }) => {
      form.reset({ name });
      showToast((toast) => toast.success("Workspace renamed"));
    },
    onError: (error) => {
      applyServerErrors(form, error);
    },
  });

  const onSubmit = form.handleSubmit(({ name }) => {
    if (name === workspace.name) {
      form.reset({ name });
      return;
    }
    rename.mutate({ name });
  });

  return (
    <section aria-labelledby="name-heading" className="flex flex-col gap-3">
      <h2 id="name-heading" className="text-base font-semibold">
        Name
      </h2>
      <form
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        className="flex flex-col gap-3 rounded-lg border p-3"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Controller
            name="name"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined} className="min-w-0 flex-1">
                <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
                <Input
                  {...field}
                  id="workspace-name"
                  autoComplete="off"
                  maxLength={100}
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          {/* An invisible label keeps the button level with the input. */}
          <Field className="w-auto">
            <FieldLabel aria-hidden className="invisible max-sm:hidden">
              Save
            </FieldLabel>
            <Button type="submit" disabled={rename.isPending}>
              {rename.isPending && <Spinner data-icon="inline-start" />}
              Save name
            </Button>
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          Everyone in the workspace sees the new name. Links keep working.
        </p>
        <FormRootError error={form.formState.errors.root?.server} problem={rename.error} />
      </form>
    </section>
  );
}

const POLICIES = [
  {
    key: "enforce2fa",
    label: "Two-factor authentication",
    on: "Required: members without an authenticator app can't open the workspace.",
    off: "Not required.",
  },
  {
    key: "ssoRequired",
    label: "Single sign-on",
    on: "Required: members sign in with the company's identity provider.",
    off: "Not required: members can sign in with a password.",
  },
] as const;

/** Read-only: the API has no way to change them yet. */
export function SecurityPolicies({ workspace }: { workspace: CurrentWorkspace }) {
  return (
    <section aria-labelledby="security-heading" className="flex flex-col gap-3">
      <h2 id="security-heading" className="text-base font-semibold">
        Security
      </h2>
      <dl className="divide-y rounded-lg border">
        {POLICIES.map((policy) => {
          const on = workspace[policy.key];
          return (
            <div key={policy.key} className="flex flex-wrap items-start gap-x-3 gap-y-1 p-3">
              <dt className="min-w-0 flex-1 text-sm font-medium">{policy.label}</dt>
              <dd className="contents">
                <Badge variant={on ? "default" : "outline"}>{on ? "On" : "Off"}</Badge>
                <p className="w-full text-sm text-muted-foreground">
                  {on ? policy.on : policy.off}
                </p>
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="text-xs text-muted-foreground">These can't be changed in the app yet.</p>
    </section>
  );
}
