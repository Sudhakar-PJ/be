import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { CustomField, WorkspaceMember } from "@/lib/api/responses";
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL } from "@/lib/task-labels";

import { hasFilters, SEARCH_MAX, type TaskSearch } from "./search";

const ANY = "__any";
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Search and filters for the task list. Every change goes to the URL (through `onChange`),
 * so a reload or a shared link shows the same list. Search waits for a pause in typing.
 */
export function TaskFilters({
  search,
  onChange,
  members,
  customFields,
  status = true,
}: {
  search: TaskSearch;
  onChange: (next: TaskSearch) => void;
  /** The board leaves out the status filter: its columns are the statuses. */
  status?: boolean;
  members: WorkspaceMember[] | undefined;
  customFields: CustomField[];
}) {
  const set = <K extends keyof TaskSearch>(key: K, value: TaskSearch[K] | undefined) => {
    onChange(without({ ...search, [key]: value }));
  };
  const setField = (fieldKey: string, option: string | undefined) => {
    const cf = without<Record<string, string | undefined>>({
      ...search.cf,
      [fieldKey]: option,
    }) as Record<string, string>;
    set("cf", Object.keys(cf).length > 0 ? cf : undefined);
  };

  const memberName = (id: string) =>
    id === "me"
      ? "Me"
      : id === "unassigned"
        ? "Unassigned"
        : (members?.find((m) => m.userId === id)?.fullName ?? "Former member");

  const chips: { label: string; remove: () => void }[] = [];
  if (search.q)
    chips.push({
      label: `“${search.q.length > 60 ? `${search.q.slice(0, 60)}…` : search.q}”`,
      remove: () => {
        set("q", undefined);
      },
    });
  if (search.status)
    chips.push({
      label: `Status: ${STATUS_LABEL[search.status]}`,
      remove: () => {
        set("status", undefined);
      },
    });
  if (search.priority)
    chips.push({
      label: `Priority: ${PRIORITY_LABEL[search.priority]}`,
      remove: () => {
        set("priority", undefined);
      },
    });
  if (search.type)
    chips.push({
      label: `Type: ${TYPE_LABEL[search.type]}`,
      remove: () => {
        set("type", undefined);
      },
    });
  if (search.assignee)
    chips.push({
      label: `Assignee: ${memberName(search.assignee)}`,
      remove: () => {
        set("assignee", undefined);
      },
    });
  for (const [key, option] of Object.entries(search.cf ?? {})) {
    const name = customFields.find((f) => f.fieldKey === key)?.name ?? key;
    chips.push({
      label: `${name}: ${option}`,
      remove: () => {
        setField(key, undefined);
      },
    });
  }

  const phone = useMediaQuery("(max-width: 639px)");
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const filterCount = chips.length - (search.q ? 1 : 0);
  // A removed chip takes its button with it: focus moves to the chip now in its place, else
  // the last one, else the search box.
  const rootRef = useRef<HTMLDivElement>(null);
  const refocus = (index: number) => {
    requestAnimationFrame(() => {
      const root = rootRef.current;
      if (!root) return;
      const left = root.querySelectorAll<HTMLElement>("[data-chip-remove]");
      const next = left[Math.min(index, left.length - 1)] ?? root.querySelector("input");
      next?.focus();
    });
  };

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      <div role="search" className="flex flex-wrap items-center gap-2">
        <SearchBox
          value={search.q ?? ""}
          onSearch={(q) => {
            set("q", q || undefined);
          }}
        />
        {/* Phones: the filters fold away behind one button, so the list starts on screen. */}
        {phone && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => {
              setOpen((was) => !was);
            }}
          >
            <ListFilterIcon data-icon="inline-start" />
            Filters{filterCount > 0 ? ` (${String(filterCount)})` : ""}
          </Button>
        )}
        <div
          id={panelId}
          hidden={phone && !open}
          className={phone ? "flex w-full flex-wrap gap-2" : "contents"}
        >
          {status && (
            <FilterSelect
              label="Status"
              value={search.status}
              options={Object.entries(STATUS_LABEL)}
              onChange={(v) => {
                set("status", v as TaskSearch["status"]);
              }}
            />
          )}
          <FilterSelect
            label="Priority"
            value={search.priority}
            options={Object.entries(PRIORITY_LABEL)}
            onChange={(v) => {
              set("priority", v as TaskSearch["priority"]);
            }}
          />
          <FilterSelect
            label="Type"
            value={search.type}
            options={Object.entries(TYPE_LABEL)}
            onChange={(v) => {
              set("type", v as TaskSearch["type"]);
            }}
          />
          <FilterSelect
            label="Assignee"
            value={search.assignee}
            options={[
              ["me", "Me"],
              ["unassigned", "Unassigned"],
              ...(members ?? []).map((m): [string, string] => [m.userId, m.fullName]),
              // A former member in a shared link still shows as chosen.
              ...(search.assignee &&
              search.assignee !== "me" &&
              search.assignee !== "unassigned" &&
              !members?.some((m) => m.userId === search.assignee)
                ? [[search.assignee, memberName(search.assignee)] as [string, string]]
                : []),
            ]}
            onChange={(v) => {
              set("assignee", v);
            }}
          />
          {customFields.map((field) => (
            <FilterSelect
              key={field.id}
              label={field.name}
              value={search.cf?.[field.fieldKey]}
              options={(field.options ?? []).map((o): [string, string] => [o, o])}
              onChange={(v) => {
                setField(field.fieldKey, v);
              }}
            />
          ))}
        </div>
      </div>
      {hasFilters(search) && (
        <div
          role="group"
          className="flex flex-wrap items-center gap-1.5"
          aria-label="Active filters"
        >
          {chips.map((chip, index) => (
            <span
              key={chip.label}
              className="inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-md border bg-muted/50 pr-0.5 pl-2 text-xs pointer-coarse:h-11"
            >
              <span className="truncate">{chip.label}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                data-chip-remove
                aria-label={`Remove filter: ${chip.label}`}
                onClick={() => {
                  chip.remove();
                  refocus(index);
                }}
              >
                <XIcon />
              </Button>
            </span>
          ))}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              onChange({});
              refocus(0);
            }}
          >
            Clear all
          </Button>
        </div>
      )}
    </div>
  );
}

/** Drops keys whose value is undefined, so the URL holds only the filters in use. */
function without<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | undefined;
  options: [value: string, label: string][];
  onChange: (value: string | undefined) => void;
}) {
  const id = useId();
  return (
    <div className="flex max-w-full min-w-0 items-center">
      <span id={id} className="sr-only">
        {label}
      </span>
      <Select
        value={value ?? ANY}
        onValueChange={(next) => {
          onChange(next === ANY ? undefined : next);
        }}
      >
        <SelectTrigger size="sm" aria-labelledby={id} className="max-w-64 min-w-0">
          <span className="min-w-0 truncate text-muted-foreground" title={label}>
            {label}:
          </span>
          <span className="min-w-0 truncate">
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Any</SelectItem>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  // The latest callback, so a re-render (rows arriving) doesn't restart the pause.
  const onSearchRef = useRef(onSearch);
  useEffect(() => {
    onSearchRef.current = onSearch;
  });
  // The URL changed without us (back button, "Clear all"): show what it says.
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(value);
    }
  }, [value]);
  // Waits for a pause in typing: one request per search, not one per keystroke.
  useEffect(() => {
    const q = text.trim();
    if (q === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = q;
      onSearchRef.current(q);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [text]);

  return (
    <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label="Search tasks"
        placeholder="Search tasks…"
        spellCheck={false}
        value={text}
        maxLength={SEARCH_MAX}
        onChange={(event) => {
          setText(event.target.value);
        }}
        className="h-8 pl-8"
      />
    </div>
  );
}
