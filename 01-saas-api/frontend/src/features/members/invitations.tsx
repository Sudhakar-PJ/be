import { zodResolver } from "@hookform/resolvers/zod";
import { CheckIcon, CopyIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { FormRootError } from "@/components/forms/form-root-error";
import { ErrorState } from "@/components/states/error-state";
import { notifyProblem, showToast } from "@/components/states/notify-problem";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspaceMembers } from "@/features/projects/api";
import { ROLE_LABEL } from "@/features/workspaces/permissions";
import type { Invitation, WorkspaceMember } from "@/lib/api/responses";
import { applyServerErrors, type CodeMessages } from "@/lib/forms";
import { copyText } from "@/components/states/copy-text";

import {
  useInvitations,
  useInvite,
  useResendInvitation,
  useRevokeInvitation,
  type NewInvitation,
} from "./api";

const INVITE_ROLES = ["ADMIN", "MEMBER", "VIEWER"] as const;

// Limits match the backend's createInvitationSchema.
const schema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Enter an email address")
    .max(255, "Use 255 characters or fewer")
    .pipe(z.email("Enter an email address, like dana@example.com")),
  role: z.enum(INVITE_ROLES),
});
type Values = z.infer<typeof schema>;

const MESSAGES: CodeMessages<Values> = {
  // One pending invitation per address (an expired one no longer counts).
  INVITATION_ALREADY_PENDING: {
    field: "email",
    message: "This address already has an invitation. Withdraw it below to send a new one.",
  },
  // The member list check below catches this first; the server has the last word.
  INVITEE_ALREADY_MEMBER: { field: "email", message: "Already a member of this workspace." },
};

/** Invitations: send one (email and role), and the pending ones with Withdraw. Admins. */
export function Invitations({ workspaceId }: { workspaceId: string }) {
  return (
    <section aria-labelledby="invitations-heading" className="flex flex-col gap-3">
      <h2 id="invitations-heading" className="text-base font-semibold">
        Invitations
      </h2>
      <InviteForm workspaceId={workspaceId} />
      <PendingInvitations workspaceId={workspaceId} />
    </section>
  );
}

function InviteForm({ workspaceId }: { workspaceId: string }) {
  const members = useWorkspaceMembers(workspaceId);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", role: "MEMBER" },
  });
  // The link to the last invitation sent, offered once. Component state only: the token is
  // a bearer secret and stays out of the query cache.
  const [sent, setSent] = useState<{ email: string; link: string } | null>(null);
  // After a send: ready for the next one (the button lost focus while it was disabled).
  // In an effect, because reset() drops the field refs until the form renders again.
  const { setFocus } = form;
  useEffect(() => {
    if (sent) setFocus("email");
  }, [sent, setFocus]);
  const reveal = (token: string, { email }: NewInvitation) => {
    setSent({ email, link: `${window.location.origin}/invitations/${token}` });
  };
  const invite = useInvite(workspaceId, reveal, {
    onSuccess: (_, { email }) => {
      form.reset({ email: "", role: form.getValues("role") });
      showToast((toast) => toast.success(`Invitation sent to ${email}`));
    },
    onError: (error) => {
      applyServerErrors(form, error, MESSAGES);
    },
  });

  const onSubmit = form.handleSubmit((values) => {
    setSent(null);
    if (isMember(members.data, values.email)) {
      form.setError(
        "email",
        { message: "Already a member of this workspace." },
        { shouldFocus: true },
      );
      return;
    }
    invite.mutate(values satisfies NewInvitation);
  });

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start gap-2">
          <Controller
            name="email"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field
                data-invalid={fieldState.invalid || undefined}
                className="min-w-0 flex-1 basis-64"
              >
                <FieldLabel htmlFor="invite-email">Email</FieldLabel>
                <Input
                  {...field}
                  id="invite-email"
                  type="email"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="dana@example.com"
                  aria-invalid={fieldState.invalid}
                />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            name="role"
            control={form.control}
            render={({ field }) => (
              <Field className="w-32">
                <FieldLabel htmlFor="invite-role">Role</FieldLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="invite-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INVITE_ROLES.map((role) => (
                      <SelectItem key={role} value={role}>
                        {ROLE_LABEL[role]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          />
          {/* An invisible label, the size of the inputs' ones, keeps the button level with them. */}
          <Field className="w-auto">
            <FieldLabel aria-hidden className="invisible">
              Send
            </FieldLabel>
            <Button type="submit" disabled={invite.isPending}>
              {invite.isPending && <Spinner data-icon="inline-start" />}
              Send invitation
            </Button>
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          They get an email with a link that works for 7 days, for that address only. Owners are
          made from existing members.
        </p>
        <FormRootError error={form.formState.errors.root?.server} problem={invite.error} />
      </form>
      {sent && (
        <SentLink
          sent={sent}
          onDismiss={() => {
            setSent(null);
          }}
        />
      )}
    </div>
  );
}

/** "Copy invite link", for an email that doesn't arrive. Gone once dismissed. */
function SentLink({
  sent,
  onDismiss,
}: {
  sent: { email: string; link: string };
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Alert>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words">
          Sent to {sent.email}. If the email doesn't arrive, send them the link yourself: it only
          works for that address.
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            copyText(sent.link, () => {
              setCopied(true);
            });
          }}
        >
          {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {copied ? "Copied" : "Copy invite link"}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={onDismiss}>
          <XIcon />
        </Button>
      </AlertDescription>
    </Alert>
  );
}

const expiresIn = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function PendingInvitations({ workspaceId }: { workspaceId: string }) {
  const invitations = useInvitations(workspaceId);
  const members = useWorkspaceMembers(workspaceId);
  if (invitations.isError) {
    return <ErrorState error={invitations.error} onRetry={() => void invitations.refetch()} />;
  }
  if (invitations.isPending) {
    return <Skeleton className="h-12 w-full" />;
  }
  if (invitations.data.length === 0) {
    return <p className="text-sm text-muted-foreground">No pending invitations.</p>;
  }
  return (
    <ul className="divide-y rounded-lg border" aria-label="Pending invitations">
      {invitations.data.map((invitation) => (
        <PendingRow
          key={invitation.id}
          workspaceId={workspaceId}
          invitation={invitation}
          inviter={members.data?.find((m) => m.userId === invitation.invitedBy)?.fullName}
        />
      ))}
    </ul>
  );
}

function PendingRow({
  workspaceId,
  invitation,
  inviter,
}: {
  workspaceId: string;
  invitation: Invitation;
  inviter: string | undefined;
}) {
  const revoke = useRevokeInvitation(workspaceId, {
    onSuccess: () => {
      showToast((toast) => toast.success(`Invitation to ${invitation.email} withdrawn`));
    },
    onError: (error) => {
      if (error.code === "INVITATION_NOT_FOUND") {
        showToast((toast) =>
          toast.info("That invitation was already used or has expired", {
            description: "The list is up to date now.",
          }),
        );
      } else {
        notifyProblem(error);
      }
    },
  });
  const resend = useResendInvitation(workspaceId, {
    onSuccess: () => {
      showToast((toast) =>
        toast.success(`Invitation sent again to ${invitation.email}`, {
          description: "The earlier link no longer works.",
        }),
      );
    },
    onError: (error) => {
      if (error.code === "INVITATION_NOT_FOUND") {
        showToast((toast) =>
          toast.info("That invitation was already used or withdrawn", {
            description: "The list is up to date now.",
          }),
        );
      } else {
        notifyProblem(error);
      }
    },
  });
  const busy = revoke.isPending || resend.isPending;
  const days = daysUntil(invitation.expiresAt);
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="truncate text-sm font-medium" title={invitation.email}>
          {invitation.email}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {inviter ? `Invited by ${inviter} · ` : ""}expires {expiresIn.format(days, "day")}
        </span>
      </div>
      <Badge variant="secondary">{ROLE_LABEL[invitation.role]}</Badge>
      <Button
        variant="ghost"
        size="sm"
        pending={resend.isPending}
        disabled={busy}
        aria-label={`Send the invitation to ${invitation.email} again`}
        onClick={() => {
          resend.mutate({ inviteId: invitation.id });
        }}
      >
        {resend.isPending && <Spinner data-icon="inline-start" />}
        Resend
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        pending={revoke.isPending}
        aria-label={`Withdraw invitation to ${invitation.email}`}
        onClick={() => {
          revoke.mutate({ inviteId: invitation.id });
        }}
      >
        {revoke.isPending && <Spinner data-icon="inline-start" />}
        Withdraw
      </Button>
    </li>
  );
}

function isMember(members: WorkspaceMember[] | undefined, email: string): boolean {
  const wanted = email.trim().toLowerCase();
  return !!members?.some((m) => m.email.toLowerCase() === wanted);
}

/** Whole days from now until `iso`, at least 0. */
function daysUntil(iso: string): number {
  return Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000));
}
