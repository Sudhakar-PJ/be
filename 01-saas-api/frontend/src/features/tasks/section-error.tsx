import { problemMessage } from "@/components/states/notify-problem";
import { isApiProblem } from "@/lib/api/problem";

/** A part of the task that didn't load: why, when it's worth saying, and a way to retry. */
export function SectionError({
  what,
  error,
  onRetry,
}: {
  /** "Subtasks", "Links", "Activity". */
  what: string;
  error: unknown;
  onRetry: () => void;
}) {
  const reason = isApiProblem(error) ? problemMessage(error) : null;
  return (
    <p className="text-sm text-destructive">
      {what} didn't load
      {reason && (reason.title === "Too many requests" || reason.title === "Can't reach Docket")
        ? `: ${reason.title.toLowerCase()}. ${reason.detail ?? ""}`
        : "."}{" "}
      <button type="button" className="underline underline-offset-2" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}
