import { useId } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchBox } from "@/features/tasks/search-box";

import { PROJECT_SEARCH_MAX, type ProjectSearch } from "./search";

const ALL = "all";
const STATUS_OPTIONS: [value: string, label: string][] = [
  [ALL, "All"],
  ["active", "Active"],
  ["archived", "Archived"],
];

/** Search by name or key, and a status filter. Changes go to the URL through `onChange`. */
export function ProjectFilters({
  search,
  onChange,
}: {
  search: ProjectSearch;
  onChange: (next: ProjectSearch) => void;
}) {
  const statusId = useId();
  // Only the params in use, so the URL stays short.
  const set = (next: ProjectSearch) => {
    onChange(Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)));
  };
  return (
    <div role="search" className="flex min-w-0 flex-wrap items-center gap-2">
      <SearchBox
        label="Search projects"
        placeholder="Search projects…"
        maxLength={PROJECT_SEARCH_MAX}
        value={search.q ?? ""}
        onSearch={(q) => {
          set({ ...search, q: q || undefined });
        }}
      />
      <span id={statusId} className="sr-only">
        Status
      </span>
      <Select
        value={search.status ?? ALL}
        onValueChange={(next) => {
          set({
            ...search,
            status: next === "active" || next === "archived" ? next : undefined,
          });
        }}
      >
        <SelectTrigger size="sm" aria-labelledby={statusId}>
          <span className="text-muted-foreground">Status:</span> <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {STATUS_OPTIONS.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
