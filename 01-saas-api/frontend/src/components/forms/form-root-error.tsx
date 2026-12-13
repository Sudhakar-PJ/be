import { CircleAlertIcon } from "lucide-react";

import { CorrelationId } from "@/components/states/error-state";
import { problemReport } from "@/components/states/notify-problem";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { isApiProblem } from "@/lib/api/problem";
import type { RootErrorType } from "@/lib/forms";

interface FormRootErrorProps {
  /** `form.formState.errors.root?.server` */
  error: { type?: string | number; message?: string } | undefined;
  /** The mutation's error, for the correlation ID. */
  problem?: unknown;
}

/** The form's own error, above its submit button: the errors that belong to no field. */
export function FormRootError({ error, problem }: FormRootErrorProps) {
  if (!error?.message) return null;
  const isUnexpected = error.type === ("problem" satisfies RootErrorType);
  const report = isUnexpected && isApiProblem(problem) && problem.correlationId ? problem : null;
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertDescription>
        <p>{error.message}</p>
        {report?.correlationId && (
          <CorrelationId id={report.correlationId} report={problemReport(report)} />
        )}
      </AlertDescription>
    </Alert>
  );
}
