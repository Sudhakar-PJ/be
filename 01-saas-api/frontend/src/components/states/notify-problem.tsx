import type { toast as sonnerToast } from "sonner";

import { classifyProblem } from "@/lib/api/errors";
import type { ApiProblem } from "@/lib/api/problem";

/** Plain text a user can paste into a support message. */
export function problemReport(problem: ApiProblem): string {
  return [
    problem.title,
    problem.detail,
    `Code: ${problem.code}`,
    problem.correlationId ? `Correlation ID: ${problem.correlationId}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The problem as one sentence, for an inline message: "Title. Detail". */
export function problemSentence(problem: ApiProblem): string {
  const { title, detail } = problemMessage(problem);
  return detail ? `${title}. ${detail}` : title;
}

/** The words for a problem: the app's own for load and network trouble, else the server's. */
export function problemMessage(problem: ApiProblem): {
  title: string;
  detail: string | undefined;
} {
  const action = classifyProblem(problem);
  if (action.kind === "rate-limited") {
    return {
      title: "Too many requests",
      detail:
        action.retryAfterSeconds !== undefined
          ? `Try again in ${String(action.retryAfterSeconds)} seconds.`
          : "Wait a moment, then try again.",
    };
  }
  if (problem.code === "NETWORK_ERROR") {
    return { title: "Can't reach Docket", detail: "Check your connection, then try again." };
  }
  if (action.kind === "busy") {
    return { title: "Docket is busy", detail: "Try again in a moment." };
  }
  return { title: problem.title, detail: problem.detail };
}

/**
 * Shows a toast. Sonner isn't in the first-load bundle: the root mounts its Toaster lazily,
 * and this loads the same chunk on first use (already cached by then).
 */
export function showToast(show: (toast: typeof sonnerToast) => void) {
  void import("sonner").then(({ toast }) => {
    show(toast);
  });
}

/** An error toast: what happened, what to do, and the ID support needs. */
export function notifyProblem(problem: ApiProblem) {
  const { title, detail } = problemMessage(problem);
  problemToast(problem, title, detail);
}

/** An error toast headed by what didn't happen ("API-12 stayed in To do"), then why. */
export function notifyFailure(title: string, problem: ApiProblem) {
  problemToast(problem, title, problemSentence(problem));
}

function problemToast(problem: ApiProblem, title: string, detail: string | undefined) {
  showToast((toast) =>
    toast.error(title, {
      description: (
        <>
          {detail}
          {problem.correlationId && (
            <span className="mt-1 block font-mono text-xs break-all">
              ID {problem.correlationId}
            </span>
          )}
        </>
      ),
      action: problem.correlationId
        ? {
            label: "Copy details",
            onClick: () => {
              void navigator.clipboard.writeText(problemReport(problem));
            },
          }
        : undefined,
    }),
  );
}
