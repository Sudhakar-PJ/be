import { StatusRail } from "@/components/status-rail";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { TaskPriority, TaskStatus } from "@/lib/api/types";
import { PRIORITY_LABEL } from "@/lib/task-labels";
import { cn } from "@/lib/utils";
import { useState } from "react";

import { Row, Section } from "./section";

interface SampleRow {
  key: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  estimate: number | null;
  assignee: string | null;
  initials: string;
  due: string;
  version: number;
  updated: string;
}

const ROWS: SampleRow[] = [
  {
    key: "API-142",
    priority: "URGENT",
    estimate: 6,
    title: "Rotate JWT signing keys without logging users out",
    status: "IN_PROGRESS",
    assignee: "Priya Raman",
    initials: "PR",
    due: "Dec 15",
    version: 7,
    updated: "2h ago",
  },
  {
    key: "API-139",
    priority: "HIGH",
    estimate: 3,
    title: "Webhook deliveries retry forever when the endpoint returns 410 Gone",
    status: "IN_REVIEW",
    assignee: "Marcus Lee",
    initials: "ML",
    due: "Dec 13",
    version: 4,
    updated: "25m ago",
  },
  {
    key: "API-153",
    priority: "LOW",
    estimate: null,
    title:
      "Workspace export streams NDJSON but a connection cut off mid-stream still produces a file that looks complete",
    status: "BACKLOG",
    assignee: null,
    initials: "",
    due: "—",
    version: 2,
    updated: "5d ago",
  },
  {
    key: "API-147",
    priority: "MEDIUM",
    estimate: 1.5,
    title: "Return 412 when If-Match is stale on task updates",
    status: "DONE",
    assignee: "Ana Souza",
    initials: "AS",
    due: "Dec 10",
    version: 9,
    updated: "3d ago",
  },
];

const head = "h-8 text-xs font-medium text-muted-foreground";

// Urgent is the only priority that earns colour; the rest step down in weight.
const PRIORITY_CLASS: Record<TaskPriority, string> = {
  URGENT: "font-medium text-destructive-text",
  HIGH: "font-medium",
  MEDIUM: "",
  LOW: "text-muted-foreground",
};

export function Data() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(["API-142"]));
  const toggle = (key: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  return (
    <>
      <Section id="table" title="Task table (Ledger density: 36px rows, 13px text)">
        <div className="rounded-lg border">
          <Table className="text-[13px]">
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow className="hover:bg-transparent">
                <TableHead className={`${head} w-8 pl-3`}>
                  <span className="sr-only">Select</span>
                </TableHead>
                <TableHead className={head}>Key</TableHead>
                <TableHead className={head}>Title</TableHead>
                <TableHead className={head}>Status</TableHead>
                <TableHead className={head}>Priority</TableHead>
                <TableHead className={head}>Assignee</TableHead>
                <TableHead className={`${head} text-right`}>Due</TableHead>
                <TableHead className={`${head} text-right`}>Estimate</TableHead>
                <TableHead className={`${head} pr-3 text-right`}>Version</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ROWS.map((row) => (
                <TableRow
                  key={row.key}
                  data-state={selected.has(row.key) ? "selected" : undefined}
                  className="h-9 [&>td]:py-1.5"
                >
                  <TableCell className="w-8 pl-3">
                    <Checkbox
                      checked={selected.has(row.key)}
                      onCheckedChange={(checked) => {
                        toggle(row.key, checked === true);
                      }}
                      aria-label={`Select ${row.key}`}
                    />
                  </TableCell>
                  <TableCell className="bg-muted font-mono text-xs">{row.key}</TableCell>
                  <TableCell className="w-full max-w-0 min-w-72">
                    <span className="block truncate" title={row.title}>
                      {row.title}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusRail status={row.status} />
                  </TableCell>
                  <TableCell className={cn("whitespace-nowrap", PRIORITY_CLASS[row.priority])}>
                    {PRIORITY_LABEL[row.priority]}
                  </TableCell>
                  <TableCell>
                    {row.assignee ? (
                      <span className="flex items-center gap-2">
                        <Avatar size="sm">
                          <AvatarFallback>{row.initials}</AvatarFallback>
                        </Avatar>
                        {row.assignee}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Unassigned</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.due}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.estimate === null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      `${row.estimate}h`
                    )}
                  </TableCell>
                  <TableCell className="pr-3 text-right text-muted-foreground tabular-nums">
                    <span className="text-foreground">v{row.version}</span> · {row.updated}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Section>
      <Section id="tabs" title="Tabs and avatars">
        <Tabs defaultValue="list" className="max-w-md">
          <TabsList>
            <TabsTrigger value="list">List</TabsTrigger>
            <TabsTrigger value="board">Board</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>
          <TabsContent value="list" className="text-sm text-muted-foreground">
            12 tasks in Platform API.
          </TabsContent>
          <TabsContent value="board" className="text-sm text-muted-foreground">
            Columns by status.
          </TabsContent>
          <TabsContent value="activity" className="text-sm text-muted-foreground">
            Every change, newest first.
          </TabsContent>
        </Tabs>
        <Row label="Avatars">
          <Avatar size="sm">
            <AvatarFallback>PR</AvatarFallback>
          </Avatar>
          <Avatar>
            <AvatarFallback>ML</AvatarFallback>
          </Avatar>
          <Avatar size="lg">
            <AvatarFallback>KW</AvatarFallback>
          </Avatar>
        </Row>
      </Section>
    </>
  );
}
