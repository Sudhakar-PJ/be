import { createFileRoute } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, PencilIcon, Trash2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { notifyProblem, showToast } from "@/components/states/notify-problem";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useProjectAccess } from "@/features/projects/access";
import { useProject, useSetArchived, useWorkspaceMembers } from "@/features/projects/api";
import { DeleteProjectDialog } from "@/features/projects/delete-project-dialog";
import { EditProjectDialog } from "@/features/projects/edit-project-dialog";
import { ProjectMembers } from "@/features/projects/project-members";
import type { Project } from "@/lib/api/responses";

export const Route = createFileRoute("/_app/w/$workspaceId/projects/$projectId/about")({
  staticData: { title: "Project" },
  component: AboutPage,
});

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function AboutPage() {
  const { workspaceId, projectId } = Route.useParams();
  // The layout has loaded it (and handled not-found and errors) before this renders.
  const project = useProject(workspaceId, projectId);
  if (!project.data) return null;
  return <ProjectDetails workspaceId={workspaceId} project={project.data} />;
}

function ProjectDetails({ workspaceId, project }: { workspaceId: string; project: Project }) {
  const access = useProjectAccess(workspaceId, project);
  const members = useWorkspaceMembers(workspaceId);
  const archived = project.status === "ARCHIVED";
  const lead = project.leadId ? members.data?.find((m) => m.userId === project.leadId) : null;

  const setArchived = useSetArchived(workspaceId, project.id, {
    onSuccess: (saved, { archived: nowArchived }) => {
      showToast((toast) =>
        toast.success(nowArchived ? `${saved.name} archived` : `${saved.name} is active again`, {
          ...(nowArchived
            ? {
                action: {
                  label: "Undo",
                  onClick: () => {
                    setArchived.mutate({ archived: false });
                  },
                },
              }
            : {}),
        }),
      );
    },
    onError: notifyProblem,
  });

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <section aria-label="Description and actions" className="flex flex-col gap-3">
        {project.description ? (
          <p className="max-w-[70ch] text-sm whitespace-pre-line break-words">
            {project.description}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">No description.</p>
        )}

        {(access.edit || access.admin) && (
          <div className="flex flex-wrap gap-2">
            {access.edit && (
              <EditProjectDialog
                workspaceId={workspaceId}
                project={project}
                canManage={access.manage}
              >
                <Button variant="outline" size="sm">
                  <PencilIcon data-icon="inline-start" />
                  Edit
                </Button>
              </EditProjectDialog>
            )}
            {access.admin && (
              <Button
                variant="outline"
                size="sm"
                disabled={setArchived.isPending}
                onClick={() => {
                  setArchived.mutate({ archived: !archived });
                }}
              >
                {setArchived.isPending ? (
                  <Spinner data-icon="inline-start" />
                ) : archived ? (
                  <ArchiveRestoreIcon data-icon="inline-start" />
                ) : (
                  <ArchiveIcon data-icon="inline-start" />
                )}
                {archived ? "Unarchive" : "Archive"}
              </Button>
            )}
            {access.admin && (
              <DeleteProjectDialog workspaceId={workspaceId} project={project}>
                <Button variant="outline" size="sm" className="text-destructive-text">
                  <Trash2Icon data-icon="inline-start" />
                  Delete
                </Button>
              </DeleteProjectDialog>
            )}
          </div>
        )}
      </section>

      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <Detail label="Lead">
          {lead ? (
            <span className="break-words">{lead.fullName}</span>
          ) : project.leadId && !members.data ? (
            <Skeleton className="h-4 w-32" />
          ) : (
            <span className="text-muted-foreground">
              {project.leadId ? "Former member" : "No lead"}
            </span>
          )}
        </Detail>
        <Detail label="Visible to">
          {project.visibility === "PRIVATE"
            ? "Project members, its creator and workspace admins"
            : "Everyone in the workspace"}
        </Detail>
        <Detail label="Status">{archived ? "Archived" : "Active"}</Detail>
        <Detail label="Created">
          <time dateTime={project.createdAt} className="tabular-nums">
            {dateTime.format(new Date(project.createdAt))}
          </time>
        </Detail>
      </dl>

      <ProjectMembers workspaceId={workspaceId} projectId={project.id} canManage={access.admin} />
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
