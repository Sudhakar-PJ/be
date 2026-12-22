import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import { PROJECT_PICKER_LIMIT, useProjectSearch } from "./api";

export const ALL_PROJECTS = "all";

interface Choice {
  id: string;
  name: string;
  key?: string;
  archived?: boolean;
}

const ALL: Choice = { id: ALL_PROJECTS, name: "All projects" };

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [value, ms]);
  return debounced;
}

/**
 * "All projects" or one active project, found by a search the API runs (name or key), so a
 * workspace with more projects than one page can still pick any of them. A button opens a
 * search box over a listbox (the ARIA combobox pattern): arrows move, Enter picks, Esc closes.
 */
export function ProjectPicker({
  id,
  workspaceId,
  value,
  onChange,
  invalid,
}: {
  id: string;
  workspaceId: string;
  value: string;
  onChange: (projectId: string) => void;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<Choice>(ALL);
  const query = useDebounced(search, 250);
  const projects = useProjectSearch(workspaceId, query, open);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  // "All projects" only while nothing is typed: a search is for one project.
  const choices: Choice[] = [
    ...(search.trim() ? [] : [ALL]),
    ...(projects.data?.projects.map((p) => ({
      id: p.id,
      name: p.name,
      key: p.key,
      archived: p.status === "ARCHIVED",
    })) ?? []),
  ];
  const activeIndex = Math.min(active, choices.length - 1);
  const shown = value === ALL_PROJECTS ? ALL : picked.id === value ? picked : null;

  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${String(activeIndex)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const choose = (choice: Choice) => {
    setPicked(choice);
    onChange(choice.id);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(choices.length - 1, Math.max(0, i) + step)));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : choices.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const choice = choices[activeIndex];
      if (choice) choose(choice);
    }
  };

  const optionId = (index: number) => `${listId}-${String(index)}`;
  const status = projects.isError
    ? "Projects couldn't be loaded. Close this and try again."
    : projects.isPending
      ? null
      : choices.length === 0
        ? "No active project matches."
        : projects.data.pageInfo.hasNextPage
          ? `Showing the first ${String(PROJECT_PICKER_LIMIT)}. Type to narrow it down.`
          : null;

  return (
    <Popover
      open={open}
      // Modal: inside a dialog, the list would otherwise not scroll with the wheel.
      modal
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSearch("");
          setActive(0);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          // A select-only combobox, like the Type select beside it: the label names it.
          role="combobox"
          aria-haspopup="listbox"
          aria-invalid={invalid}
          className="w-full justify-between font-normal"
        >
          <span className="min-w-0 truncate">{shown?.name ?? "One project"}</span>
          <ChevronsUpDownIcon aria-hidden className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-1.5">
        <Input
          role="combobox"
          aria-label="Find a project"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={choices.length ? optionId(activeIndex) : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Project name or key…"
          value={search}
          maxLength={100}
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label="Projects"
          aria-busy={projects.isFetching || undefined}
          className="max-h-60 overflow-y-auto"
        >
          {choices.map((choice, index) => (
            // Picked with the pointer; the search box handles the keyboard.
            <li
              key={choice.id}
              id={optionId(index)}
              role="option"
              data-index={index}
              aria-selected={choice.id === value}
              onPointerMove={() => {
                setActive(index);
              }}
              onClick={() => {
                choose(choice);
              }}
              className={cn(
                "flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 text-sm",
                index === activeIndex && "bg-accent text-accent-foreground",
              )}
            >
              <CheckIcon
                aria-hidden
                className={cn("mt-0.5 size-4 shrink-0", choice.id !== value && "invisible")}
              />
              <span className="min-w-0 flex-1 break-words">
                {choice.name}
                {choice.archived && (
                  <>
                    {" "}
                    <span className="text-muted-foreground">(archived)</span>
                  </>
                )}
              </span>
              {choice.key && (
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {choice.key}
                </span>
              )}
            </li>
          ))}
        </ul>
        <p role="status" className="px-2 text-xs text-muted-foreground empty:hidden">
          {projects.isFetching && !projects.data ? (
            <>
              <Spinner aria-hidden className="me-1.5 inline size-3" />
              Loading projects…
            </>
          ) : (
            status
          )}
        </p>
      </PopoverContent>
    </Popover>
  );
}
