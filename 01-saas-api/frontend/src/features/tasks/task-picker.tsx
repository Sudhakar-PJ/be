import { ChevronsUpDownIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import type { Task } from "@/lib/api/responses";
import { cn } from "@/lib/utils";

import { useTaskSearch } from "./detail-api";
import { useDebounced } from "@/hooks/use-debounced";

/**
 * Finds a task in the project by title: a button that opens a search box and its results.
 * `exclude` leaves out tasks that can't be chosen (the task itself, a subtask as a parent).
 */
export function TaskPicker({
  workspaceId,
  projectId,
  projectKey,
  id,
  label,
  placeholder = "Choose a task",
  exclude,
  onPick,
  disabled = false,
  invalid = false,
  children,
}: {
  workspaceId: string;
  projectId: string;
  projectKey: string;
  id?: string;
  /** The accessible name of the search box. */
  label: string;
  placeholder?: string;
  exclude: (task: Task) => boolean;
  onPick: (task: Task) => void;
  disabled?: boolean;
  invalid?: boolean;
  /** The trigger's text; the placeholder when absent. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const query = useDebounced(text, 250);
  const results = useTaskSearch(workspaceId, projectId, open ? query : "");
  const listId = useId();
  const items = results.data?.filter((task) => !exclude(task));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-invalid={invalid}
          className="w-full justify-between font-normal"
        >
          <span className={cn("min-w-0 truncate", !children && "text-muted-foreground")}>
            {children ?? placeholder}
          </span>
          <ChevronsUpDownIcon className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-72 p-2">
        <Input
          aria-label={label}
          aria-controls={listId}
          placeholder="Search by title…"
          autoComplete="off"
          value={text}
          maxLength={200}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <div
          id={listId}
          role="group"
          aria-label="Results"
          className="mt-2 max-h-64 overflow-y-auto"
        >
          {!query.trim() ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">Type part of a title.</p>
          ) : results.isError ? (
            <p className="px-2 py-1.5 text-sm text-destructive">Search failed. Try again.</p>
          ) : !items ? (
            <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground">
              <Spinner /> Searching…
            </p>
          ) : items.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">No tasks match.</p>
          ) : (
            <ul className="flex flex-col">
              {items.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() => {
                      onPick(task);
                      setOpen(false);
                      setText("");
                    }}
                  >
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {projectKey}-{task.number}
                    </span>
                    <span className="truncate">{task.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {/* The list above isn't announced as it changes: this says what it now holds. */}
        <p role="status" className="sr-only">
          {!query.trim() || results.isError
            ? ""
            : !items
              ? "Searching…"
              : items.length === 0
                ? "No tasks match."
                : `${String(items.length)} ${items.length === 1 ? "task" : "tasks"} found.`}
        </p>
      </PopoverContent>
    </Popover>
  );
}
