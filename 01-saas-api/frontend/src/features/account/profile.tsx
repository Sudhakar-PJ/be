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

const schema = z.object({
  fullName: z.string().trim().min(1, "Enter your name").max(100, "Use 100 characters or fewer"),
});
type Values = z.infer<typeof schema>;

export function Profile({ me }: { me: UserProfile }) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { fullName: me.fullName },
  });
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
      <form
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        className="flex flex-col gap-4 rounded-lg border p-3"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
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
        </div>
        <Field>
          <FieldLabel htmlFor="profile-email">Email</FieldLabel>
          <Input
            id="profile-email"
            value={me.email}
            readOnly
            className="bg-muted"
            aria-describedby="profile-email-help"
          />
          <FieldDescription id="profile-email-help">
            Your email can't be changed in the app yet.
          </FieldDescription>
        </Field>
        <FormRootError error={form.formState.errors.root?.server} problem={update.error} />
      </form>
    </section>
  );
}
