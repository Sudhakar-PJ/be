import { useRouteContext } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { problemSentence } from "@/components/states/notify-problem";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { CurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import { unwrap } from "@/lib/api/client";
import { isAbortError, isApiProblem } from "@/lib/api/problem";

import {
  chooseTarget,
  ExportCutOff,
  exportFileName,
  formatBytes,
  writeExport,
  type ExportTarget,
} from "./export-file";

type State =
  | { step: "idle" }
  | { step: "running"; bytes: number }
  | { step: "done"; bytes: number; fileName: string }
  | { step: "failed"; message: string };

/** Owners only (the API refuses everyone else). */
export function WorkspaceExport({ workspace }: { workspace: CurrentWorkspace }) {
  const { api } = useRouteContext({ from: "__root__" });
  const [state, setState] = useState<State>({ step: "idle" });
  const running = useRef<AbortController | null>(null);
  // Leaving the page stops the export: nothing keeps writing in the background.
  useEffect(() => () => running.current?.abort(), []);

  async function start() {
    const fileName = exportFileName(workspace.slug);
    let target: ExportTarget;
    try {
      target = await chooseTarget(fileName);
    } catch (error) {
      if (!isAbortError(error)) {
        setState({ step: "failed", message: "The browser couldn't open a file to save to." });
      }
      return; // the user closed the save dialog
    }
    const controller = new AbortController();
    running.current = controller;
    setState({ step: "running", bytes: 0 });
    let shown = 0;
    try {
      const body = await unwrap(
        api.POST("/api/v1/tenants/{id}/export", {
          params: { path: { id: workspace.id } },
          parseAs: "stream",
          signal: controller.signal,
        }),
      );
      if (!body) throw new ExportCutOff();
      const bytes = await writeExport(
        body,
        target,
        (n) => {
          // A render per 64 KB is plenty for a counter.
          if (n - shown < 65_536) return;
          shown = n;
          setState({ step: "running", bytes: n });
        },
        controller.signal,
      );
      setState({ step: "done", bytes, fileName });
    } catch (error) {
      // Before the stream starts the target is still open: drop it, or an empty file stays.
      await target.writable.abort().catch(() => undefined);
      if (controller.signal.aborted) setState({ step: "idle" });
      else setState({ step: "failed", message: failure(error) });
    } finally {
      running.current = null;
    }
  }

  return (
    <section aria-labelledby="export-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="export-heading" className="text-base font-semibold">
          Export workspace
        </h2>
        <p className="text-sm text-muted-foreground">
          One file with every project, every task (deleted ones included) and the audit log, as
          NDJSON: one JSON object per line. A large workspace can take a few minutes.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {state.step === "running" ? (
          <Button
            variant="outline"
            onClick={() => {
              running.current?.abort();
            }}
          >
            Stop export
          </Button>
        ) : (
          <Button onClick={() => void start()}>
            <DownloadIcon data-icon="inline-start" />
            Export workspace
          </Button>
        )}
        <p role="status" className="text-sm text-muted-foreground tabular-nums">
          {state.step === "running" && (
            <>
              {/* The counter changes every 64 KB: hidden from the live region, which says only
                  that the export started and, below, how it ended. */}
              <span className="inline-flex items-center gap-2" aria-hidden>
                <Spinner />
                Exporting… {formatBytes(state.bytes)}
              </span>
              <span className="sr-only">Exporting…</span>
            </>
          )}
          {state.step === "done" && `Saved ${state.fileName} (${formatBytes(state.bytes)}).`}
        </p>
      </div>
      {state.step === "failed" && (
        <Alert variant="destructive">
          <AlertTitle>The export didn't finish</AlertTitle>
          <AlertDescription>{state.message} Nothing was saved; try again.</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

function failure(error: unknown): string {
  if (isApiProblem(error)) return problemSentence(error);
  if (error instanceof ExportCutOff) return "The file was cut off before the end.";
  // The connection dropped mid-stream (a server failure ends the stream early).
  return "The download was cut off before the end.";
}
