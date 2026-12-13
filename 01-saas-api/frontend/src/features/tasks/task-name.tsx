import { useTask } from "./detail-api";

/** "API-12 Title" for a task ID, loading it if needed. */
export function TaskName({
  workspaceId,
  taskId,
  projectKey,
}: {
  workspaceId: string;
  taskId: string;
  projectKey: string;
}) {
  const other = useTask(workspaceId, taskId);
  if (other.isError) return <>A task you can't open</>;
  if (!other.data) return <>Loading…</>;
  return (
    <>
      <span className="font-mono text-xs text-muted-foreground">
        {projectKey}-{other.data.number}
      </span>{" "}
      {other.data.title}
    </>
  );
}
