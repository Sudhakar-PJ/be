import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { UserProfile } from "@/lib/api/responses";
import { applyServerErrors } from "@/lib/forms";

import { useUpdateProfile } from "./api";
import { ChangeEmailDialog } from "./email-change";

const schema = z.object({
  fullName: z.string().trim().min(1, "Enter your name").max(100, "Use 100 characters or fewer"),
});
type Values = z.infer<typeof schema>;

export function Profile({ me }: { me: UserProfile }) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { fullName: me.fullName },
  });
  // From the profile: still there after a reload and on other devices; gone once the link is
  // used (the profile then has the new address) or expires.
  const pending = me.pendingEmail;
  const waiting = pending && pending.toLowerCase() !== me.email.toLowerCase() ? pending : null;
  const update = useUpdateProfile({
    onSuccess: ({ fullName }) => {
      form.reset({ fullName });
      showToast((toast) => toast.success("Name saved"));
    },
    onError: (error) => {
      applyServerErrors(form, error);
    },
  });

  const onSubmit = form.handleSubmit(({ fullName }) => {
    if (fullName === me.fullName) {
      form.reset({ fullName });
      return;
    }
    update.mutate({ fullName });
  });

  return (
    <section aria-labelledby="profile-heading" className="flex flex-col gap-3">
      <h2 id="profile-heading" className="text-base font-semibold">
        Profile
      </h2>
      <div className="flex flex-col gap-4 rounded-lg border p-3">
        <form
          noValidate
          onSubmit={(event) => void onSubmit(event)}
          className="flex flex-col gap-3 sm:flex-row sm:items-start"
        >
          <Controller
            name="fullName"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined} className="min-w-0 flex-1">
                <FieldLabel htmlFor="profile-name">Name</FieldLabel>
                <Input
                  {...field}
                  id="profile-name"
                  autoComplete="name"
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
            <Button type="submit" disabled={update.isPending}>
              {update.isPending && <Spinner data-icon="inline-start" />}
              Save name
            </Button>
          </Field>
        </form>
        <FormRootError error={form.formState.errors.root?.server} problem={update.error} />
        {/* Outside the name's form: the email dialog's own form would submit it too (React
            events bubble out of portals). */}
        <Field>
          <FieldLabel htmlFor="profile-email">Email</FieldLabel>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <Input
              id="profile-email"
              value={me.email}
              readOnly
              className="min-w-0 flex-1 bg-muted"
              aria-describedby="profile-email-help"
            />
            <ChangeEmailDialog me={me} />
          </div>
          <FieldDescription id="profile-email-help" className="break-words">
            {waiting ? (
              <>
                Waiting for you to confirm <span className="font-medium">{waiting}</span>: open the
                link we sent there (it works for 24 hours). Until then you sign in with this
                address.
              </>
            ) : (
              "You sign in with this address, and email from Docket goes here."
            )}
          </FieldDescription>
        </Field>
      </div>
    </section>
  );
}
