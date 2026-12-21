import { CircleAlertIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { isApiProblem } from "@/lib/api/problem";
import { copyText } from "./copy-text";

import { problemMessage, problemReport } from "./notify-problem";

interface ErrorStateProps {
  error: unknown;
  /** Shown as the main action. Omit when retrying can't help. */
  onRetry?: () => void;
  /** Heading level context: "page" renders an h1. */
  as?: "page" | "section";
}

/** The error state of a data surface: what failed, a retry, and the ID for support. */
export function ErrorState({ error, onRetry, as = "section" }: ErrorStateProps) {
  const problem = isApiProblem(error) ? error : null;
  const message = problem ? problemMessage(problem) : null;
  const title = message?.title ?? "Something went wrong";
  const detail = message?.detail ?? "Try again. If it keeps happening, contact support.";
  const Heading = as === "page" ? "h1" : "h2";

  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlertIcon className="text-destructive-text" />
        </EmptyMedia>
        <EmptyTitle>
          <Heading className="text-base font-medium">{title}</Heading>
        </EmptyTitle>
        <EmptyDescription>{detail}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {onRetry && <Button onClick={onRetry}>Try again</Button>}
        {problem?.correlationId && (
          <CorrelationId report={problemReport(problem)} id={problem.correlationId} />
        )}
      </EmptyContent>
    </Empty>
  );
}

export function CorrelationId({ id, report }: { id: string; report: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <span className="font-mono break-all">ID {id}</span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copied ? "Copied" : "Copy error details"}
        onClick={() => {
          copyText(report, () => {
            setCopied(true);
          });
        }}
      >
        <CopyIcon />
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? "Error details copied" : ""}
      </span>
    </div>
  );
}
