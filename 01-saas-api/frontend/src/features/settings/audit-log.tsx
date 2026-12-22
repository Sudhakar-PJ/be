import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";

import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspaceMembers } from "@/features/projects/api";

import { useAuditLog } from "./api";
import {
  AUDIT_KINDS,
  joinKinds,
  kindsOf,
  type AuditFilters,
  type AuditKind,
  type AuditLogEntry,
} from "./audit-schema";
import { describeActor, describeAudit, type NameOf } from "./describe-audit";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const ANY = "any";

export function AuditLog({ workspaceId, filters }: { workspaceId: string; filters: AuditFilters }) {
  const log = useAuditLog(workspaceId, filters);
  const members = useWorkspaceMembers(workspaceId);
  const navigate = useNavigate({ from: "/w/$workspaceId/settings/audit" });
  const rows = log.data?.pages.flatMap((page) => page.items) ?? [];
  const names = new Map(members.data?.map((m) => [m.userId, m.fullName]));
  const nameOf: NameOf = (id) => names.get(id);
  const filtered = !!(filters.action ?? filters.actor ?? filters.from ?? filters.to);
  const kinds = kindsOf(filters.action);

  const setFilter = (change: Partial<AuditFilters>) => {
    void navigate({ search: (prev) => ({ ...prev, ...change }), replace: true });
  };

  return (
    <section aria-labelledby="audit-heading" className="flex flex-col gap-3">
      <div>
        <h2 id="audit-heading" className="text-base font-semibold">
          Audit log
        </h2>
        <p className="text-sm text-muted-foreground">
          Changes made in this workspace, newest first. Entries can't be edited or deleted.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KindFilter
          kinds={kinds}
          onChange={(next) => {
            setFilter({ action: joinKinds(next) });
          }}
        />
        <Field>
          <FieldLabel htmlFor="audit-actor">Done by</FieldLabel>
          <Select
            value={filters.actor ?? ANY}
            onValueChange={(value) => {
              setFilter({ actor: value === ANY ? undefined : value });
            }}
          >
            <SelectTrigger id="audit-actor" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-(--radix-select-trigger-width)">
              <SelectItem value={ANY}>Anyone</SelectItem>
              {/* Someone who left still has entries: keep the chosen id selectable. */}
              {filters.actor && !names.has(filters.actor) && (
                <SelectItem value={filters.actor}>A former member</SelectItem>
              )}
              {members.data?.map((m) => (
                <SelectItem key={m.userId} value={m.userId} className="*:[span]:last:min-w-0">
                  <span className="break-words">{m.fullName}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="audit-from">From</FieldLabel>
          <Input
            id="audit-from"
            type="date"
            value={filters.from ?? ""}
            max={filters.to}
            onChange={(event) => {
              setFilter({ from: event.target.value || undefined });
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="audit-to">To</FieldLabel>
          <Input
            id="audit-to"
            type="date"
            value={filters.to ?? ""}
            min={filters.from}
            onChange={(event) => {
              setFilter({ to: event.target.value || undefined });
            }}
          />
        </Field>
      </div>

      {log.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : log.isError ? (
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{filtered ? "Nothing matches these filters" : "Nothing yet"}</EmptyTitle>
            <EmptyDescription>
              {filtered
                ? "Clear the filters to see the whole log."
                : "Changes to projects, tasks, members and settings will show up here."}
            </EmptyDescription>
          </EmptyHeader>
          {filtered && (
            <Button
              variant="outline"
              onClick={() => {
                void navigate({ search: {}, replace: true });
              }}
            >
              Clear filters
            </Button>
          )}
        </Empty>
      ) : (
        <ul
          aria-label="Audit log"
          aria-busy={log.isPlaceholderData || undefined}
          className="divide-y rounded-lg border aria-busy:opacity-60"
        >
          {rows.map((entry) => (
            <EntryRow key={entry.id} entry={entry} nameOf={nameOf} />
          ))}
        </ul>
      )}
      {log.hasNextPage && !log.isPlaceholderData && (
        <Button
          variant="outline"
          className="self-start"
          disabled={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          {log.isFetchingNextPage && <Spinner data-icon="inline-start" />}
          Load older
        </Button>
      )}
    </section>
  );
}

/** Several kinds of change at once: a menu of checkboxes that stays open while ticking. */
function KindFilter({
  kinds,
  onChange,
}: {
  kinds: AuditKind[];
  onChange: (kinds: AuditKind[]) => void;
}) {
  const labels = AUDIT_KINDS.filter((kind) => kinds.includes(kind.value)).map((k) => k.label);
  const chosen =
    labels.length === 0
      ? "Everything"
      : labels.length <= 2
        ? labels.join(", ")
        : `${String(labels.length)} kinds`;
  return (
    <Field>
      <FieldLabel id="audit-kind-label" htmlFor="audit-kind">
        Show
      </FieldLabel>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            id="audit-kind"
            variant="outline"
            // The label, then what's chosen: "Show Tasks, Projects".
            aria-labelledby="audit-kind-label audit-kind-value"
            className="w-full min-w-0 justify-between font-normal"
          >
            <span id="audit-kind-value" className="min-w-0 truncate">
              {chosen}
            </span>
            <ChevronDownIcon data-icon="inline-end" className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-(--radix-dropdown-menu-trigger-width)">
          {AUDIT_KINDS.map((kind) => (
            <DropdownMenuCheckboxItem
              key={kind.value}
              checked={kinds.includes(kind.value)}
              // Stays open: several can be ticked in one go.
              onSelect={(event) => {
                event.preventDefault();
              }}
              onCheckedChange={(on) => {
                onChange(
                  on ? [...kinds, kind.value] : kinds.filter((value) => value !== kind.value),
                );
              }}
            >
              {kind.label}
            </DropdownMenuCheckboxItem>
          ))}
          {kinds.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  onChange([]);
                }}
              >
                Everything
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Field>
  );
}

function EntryRow({ entry, nameOf }: { entry: AuditLogEntry; nameOf: NameOf }) {
  const { summary, detail } = describeAudit(entry, nameOf);
  return (
    <li className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm break-words">
          <span className="font-medium">{describeActor(entry)}</span>{" "}
          {summary.charAt(0).toLowerCase() + summary.slice(1)}
        </p>
        {detail && <p className="text-sm break-words text-muted-foreground">{detail}</p>}
        {entry.actorType === "pat" && (
          <p className="text-sm text-muted-foreground">Through an access token</p>
        )}
      </div>
      <time
        dateTime={entry.createdAt}
        className="text-xs text-muted-foreground tabular-nums sm:shrink-0"
      >
        {when.format(new Date(entry.createdAt))}
      </time>
    </li>
  );
}
