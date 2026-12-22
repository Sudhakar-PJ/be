import { ChevronDownIcon, ListFilterIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

import { SearchBox } from "./search-box";
import {
  ASSIGNEE_MAX,
  canSortByBoard,
  CF_FIELDS_MAX,
  CF_OPTIONS_MAX,
  hasFilters,
  joinList,
  listOf,
  PRIORITIES,
  SEARCH_MAX,
  STATUSES,
  TYPES,
  type TaskSearch,
  type TaskSort,
} from "./search";

const SORT_LABEL: Record<TaskSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  priority: "Priority",
  dueDate: "Due date",
  updated: "Recently updated",
  board: "Board order",
};

const ANY = "__any";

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
  sort = true,
}: {
  search: TaskSearch;
  onChange: (next: TaskSearch) => void;
  /** The board leaves out the status filter: its columns are the statuses. */
  status?: boolean;
  /** The board leaves out the sort too: it's in board order. */
  sort?: boolean;
  members: WorkspaceMember[] | undefined;
  customFields: CustomField[];
}) {
  const set = <K extends keyof TaskSearch>(key: K, value: TaskSearch[K] | undefined) => {
    const next = { ...search, [key]: value };
    // Board order is offered for one status only: it goes when that no longer holds.
    if (next.sort === "board" && !canSortByBoard(next)) next.sort = undefined;
    onChange(without(next));
  };
  /** Adds or takes one value out of a multi-value filter. */
  const toggle = (key: "status" | "priority" | "type", value: string, on: boolean) => {
    const values = listOf(search[key]).filter((v) => v !== value);
    const all: readonly string[] =
      key === "status" ? STATUSES : key === "priority" ? PRIORITIES : TYPES;
    const chosen = new Set(on ? [...values, value] : values);
    set(key, joinList(all.filter((v) => chosen.has(v))));
  };
  /** Adds or takes one person out of the assignee filter (kept in the order picked). */
  const toggleAssignee = (value: string, on: boolean) => {
    const values = listOf(search.assignee).filter((v) => v !== value);
    set("assignee", joinList((on ? [...values, value] : values).slice(0, ASSIGNEE_MAX)));
  };
  /** Sets a custom field's chosen options; none removes its filter. */
  const setField = (fieldKey: string, options: string[]) => {
    const cf = Object.fromEntries(
      Object.entries({ ...search.cf, [fieldKey]: options.slice(0, CF_OPTIONS_MAX) }).filter(
        ([, chosen]) => chosen.length > 0,
      ),
    );
    set("cf", Object.keys(cf).length > 0 ? cf : undefined);
  };
  /** Adds or takes one option out of a custom field filter. */
  const toggleOption = (field: CustomField, option: string, on: boolean) => {
    const chosen = new Set(search.cf?.[field.fieldKey] ?? []);
    if (on) chosen.add(option);
    else chosen.delete(option);
    // In the field's own order, like the other filters.
    const known = field.options ?? [];
    setField(field.fieldKey, [
      ...known.filter((o) => chosen.has(o)),
      ...[...chosen].filter((o) => !known.includes(o)),
    ]);
  };

  const memberName = (id: string) =>
    id === "me"
      ? "Me"
      : id === "unassigned"
        ? "Unassigned"
        : // Until the members load, a name isn't known yet: not a former member.
          members
          ? (members.find((m) => m.userId === id)?.fullName ?? "Former member")
          : "…";

  /** `id` when the label may repeat (two former members). */
  const chips: { label: string; id?: string; remove: () => void }[] = [];
  if (search.q)
    chips.push({
      label: `“${search.q.length > 60 ? `${search.q.slice(0, 60)}…` : search.q}”`,
      remove: () => {
        set("q", undefined);
      },
    });
  const multi: [
    key: "status" | "priority" | "type",
    name: string,
    labels: Record<string, string>,
  ][] = [
    ["status", "Status", STATUS_LABEL],
    ["priority", "Priority", PRIORITY_LABEL],
    ["type", "Type", TYPE_LABEL],
  ];
  for (const [key, name, labels] of multi) {
    for (const value of listOf(search[key])) {
      chips.push({
        label: `${name}: ${labels[value] ?? value}`,
        remove: () => {
          toggle(key, value, false);
        },
      });
    }
  }
  for (const id of listOf(search.assignee)) {
    chips.push({
      label: `Assignee: ${memberName(id)}`,
      id: `assignee:${id}`,
      remove: () => {
        toggleAssignee(id, false);
      },
    });
  }
  for (const [key, options] of Object.entries(search.cf ?? {})) {
    const name = customFields.find((f) => f.fieldKey === key)?.name ?? key;
    for (const option of options) {
      chips.push({
        label: `${name}: ${option}`,
        remove: () => {
          setField(
            key,
            options.filter((o) => o !== option),
          );
        },
      });
    }
  }
  const assignees = listOf(search.assignee);
  // A custom field filter can only be added up to the API's limit of fields.
  const cfFull = Object.keys(search.cf ?? {}).length >= CF_FIELDS_MAX;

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
          label="Search tasks"
          placeholder="Search tasks…"
          maxLength={SEARCH_MAX}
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
            <MultiFilter
              label="Status"
              values={listOf(search.status)}
              options={STATUSES.map((v) => [v, STATUS_LABEL[v]])}
              onToggle={(v, on) => {
                toggle("status", v, on);
              }}
              onClear={() => {
                set("status", undefined);
              }}
            />
          )}
          <MultiFilter
            label="Priority"
            values={listOf(search.priority)}
            options={PRIORITIES.map((v) => [v, PRIORITY_LABEL[v]])}
            onToggle={(v, on) => {
              toggle("priority", v, on);
            }}
            onClear={() => {
              set("priority", undefined);
            }}
          />
          <MultiFilter
            label="Type"
            values={listOf(search.type)}
            options={TYPES.map((v) => [v, TYPE_LABEL[v]])}
            onToggle={(v, on) => {
              toggle("type", v, on);
            }}
            onClear={() => {
              set("type", undefined);
            }}
          />
          <MultiFilter
            label="Assignee"
            values={assignees}
            options={[
              ["me", "Me"],
              ["unassigned", "Unassigned"],
              ...(members ?? []).map((m): [string, string] => [m.userId, m.fullName]),
              // A former member in a shared link still shows as chosen.
              ...assignees
                .filter(
                  (id) =>
                    id !== "me" && id !== "unassigned" && !members?.some((m) => m.userId === id),
                )
                .map((id): [string, string] => [id, memberName(id)]),
            ]}
            // The names follow the order they were picked in.
            order="values"
            onToggle={(v, on) => {
              toggleAssignee(v, on);
            }}
            onClear={() => {
              set("assignee", undefined);
            }}
          />
          {customFields.map((field) => {
            const chosen = search.cf?.[field.fieldKey] ?? [];
            return (
              <MultiFilter
                key={field.id}
                label={field.name}
                values={chosen}
                options={[
                  ...(field.options ?? []),
                  // An option removed since, from a shared link, still shows as chosen.
                  ...chosen.filter((o) => !field.options?.includes(o)),
                ].map((o): [string, string] => [o, o])}
                disabled={cfFull && chosen.length === 0}
                onToggle={(v, on) => {
                  toggleOption(field, v, on);
                }}
                onClear={() => {
                  setField(field.fieldKey, []);
                }}
              />
            );
          })}
          {sort && (
            <FilterSelect
              label="Sort"
              value={search.sort ?? "newest"}
              options={(Object.keys(SORT_LABEL) as TaskSort[])
                .filter((v) => v !== "board" || canSortByBoard(search))
                .map((v) => [v, SORT_LABEL[v]])}
              any={false}
              onChange={(v) => {
                set("sort", v === "newest" ? undefined : (v as TaskSearch["sort"]));
              }}
            />
          )}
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
              key={chip.id ?? chip.label}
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
              // The order stays: it isn't a filter.
              onChange(search.sort ? { sort: search.sort } : {});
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

/**
 * A filter that takes several values: a menu of checkboxes that stays open while they're
 * ticked. The button says what's chosen.
 */
function MultiFilter({
  label,
  values,
  options,
  onToggle,
  onClear,
  order = "options",
  disabled = false,
}: {
  label: string;
  values: string[];
  options: [value: string, label: string][];
  onToggle: (value: string, on: boolean) => void;
  onClear: () => void;
  /** Whether the button names the chosen in the menu's order or in the order picked. */
  order?: "options" | "values";
  disabled?: boolean;
}) {
  const names =
    order === "values"
      ? values.flatMap((v) => options.filter(([o]) => o === v).map(([, text]) => text))
      : options.filter(([v]) => values.includes(v)).map(([, text]) => text);
  const chosen =
    names.length === 0
      ? "Any"
      : names.length <= 2
        ? names.join(", ")
        : `${String(names.length)} chosen`;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-64 min-w-0 font-normal"
          disabled={disabled}
          title={disabled ? `Up to ${String(CF_FIELDS_MAX)} custom fields at once` : undefined}
        >
          <span className="min-w-0 truncate text-muted-foreground">{label}:</span>{" "}
          <span className="min-w-0 truncate">{chosen}</span>
          <ChevronDownIcon data-icon="inline-end" className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        {options.map(([v, text]) => (
          <DropdownMenuCheckboxItem
            key={v}
            checked={values.includes(v)}
            // Stays open: several can be ticked in one go.
            onSelect={(event) => {
              event.preventDefault();
            }}
            onCheckedChange={(on) => {
              onToggle(v, on);
            }}
          >
            {text}
          </DropdownMenuCheckboxItem>
        ))}
        {values.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onClear}>Any {label.toLowerCase()}</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  any = true,
}: {
  label: string;
  value: string | undefined;
  options: [value: string, label: string][];
  onChange: (value: string | undefined) => void;
  /** Offers "Any" (no filter). Off for the sort, which always has a value. */
  any?: boolean;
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
          {any && <SelectItem value={ANY}>Any</SelectItem>}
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
