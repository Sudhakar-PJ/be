import { XIcon } from "lucide-react";
import { useState } from "react";

import { FormRootError } from "@/components/forms/form-root-error";
import { ErrorState } from "@/components/states/error-state";
import { notifyProblem, problemSentence } from "@/components/states/notify-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { ProjectMember, ProjectRole } from "@/lib/api/responses";

import {
  useAddProjectMember,
  useProjectMembers,
  useRemoveProjectMember,
  useWorkspaceMembers,
} from "./api";
import { PROJECT_ROLE_LABEL } from "./labels";

export function ProjectMembers({
  workspaceId,
  projectId,
  canManage,
}: {
  workspaceId: string;
  projectId: string;
  /** Add and remove: workspace admins. */
  canManage: boolean;
}) {
  const members = useProjectMembers(workspaceId, projectId);

  return (
    <section aria-labelledby="project-members" className="flex flex-col gap-3">
      <h3 id="project-members" className="text-sm font-semibold">
        Members
      </h3>
      {members.isError ? (
        <ErrorState error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <ul className="divide-y rounded-lg border">
          {members.isPending
            ? [0, 1].map((i) => (
                <li key={i} className="flex h-12 items-center px-3">
                  <Skeleton className="h-4 w-48" />
                </li>
              ))
            : members.data.map((member) => (
                <MemberRow
                  key={member.userId}
                  member={member}
                  workspaceId={workspaceId}
                  projectId={projectId}
                  canManage={canManage}
                />
              ))}
        </ul>
      )}
      {canManage && members.data && (
        <AddMember workspaceId={workspaceId} projectId={projectId} current={members.data} />
      )}
    </section>
  );
}

function MemberRow({
  member,
  workspaceId,
  projectId,
  canManage,
}: {
  member: ProjectMember;
  workspaceId: string;
  projectId: string;
  canManage: boolean;
}) {
  const remove = useRemoveProjectMember(workspaceId, projectId, { onError: notifyProblem });
  return (
    <li className="flex min-h-12 items-center gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium" title={member.fullName}>
          {member.fullName}
        </span>
        <span className="truncate text-xs text-muted-foreground" title={member.email}>
          {member.email}
        </span>
      </div>
      <Badge variant="secondary">{PROJECT_ROLE_LABEL[member.role]}</Badge>
      {canManage && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${member.fullName}`}
          disabled={remove.isPending}
          onClick={() => {
            remove.mutate({ userId: member.userId });
          }}
        >
          {remove.isPending ? <Spinner /> : <XIcon />}
        </Button>
      )}
    </li>
  );
}

function AddMember({
  workspaceId,
  projectId,
  current,
}: {
  workspaceId: string;
  projectId: string;
  current: ProjectMember[];
}) {
  const people = useWorkspaceMembers(workspaceId);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<ProjectRole>("CONTRIBUTOR");
  const add = useAddProjectMember(workspaceId, projectId, {
    onSuccess: () => {
      setUserId("");
    },
    onError: () => {
      // Shown under the form.
    },
  });
  const candidates = people.data?.filter((p) => !current.some((m) => m.userId === p.userId));
  if (candidates?.length === 0) {
    return <p className="text-sm text-muted-foreground">Everyone in the workspace is a member.</p>;
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (userId) add.mutate({ userId, role });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <Field className="min-w-0 flex-1 basis-56">
          <FieldLabel htmlFor="add-member">Add a member</FieldLabel>
          <Select value={userId} onValueChange={setUserId} disabled={!candidates}>
            <SelectTrigger id="add-member" className="w-full">
              <SelectValue placeholder={candidates ? "Choose a person" : "Loading members…"} />
            </SelectTrigger>
            <SelectContent>
              {candidates?.map((p) => (
                <SelectItem key={p.userId} value={p.userId}>
                  {p.fullName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field className="w-36">
          <FieldLabel htmlFor="add-member-role">Role</FieldLabel>
          <Select
            value={role}
            onValueChange={(next) => {
              setRole(next as ProjectRole);
            }}
          >
            <SelectTrigger id="add-member-role" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(PROJECT_ROLE_LABEL) as ProjectRole[]).map((r) => (
                <SelectItem key={r} value={r}>
                  {PROJECT_ROLE_LABEL[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Button type="submit" variant="outline" disabled={!userId || add.isPending}>
          {add.isPending && <Spinner data-icon="inline-start" />}
          Add
        </Button>
      </div>
      <FormRootError
        error={add.error ? { type: "problem", message: problemSentence(add.error) } : undefined}
        problem={add.error}
      />
    </form>
  );
}
