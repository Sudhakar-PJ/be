import { Row, Section } from "./section";

// Literal class names so Tailwind generates them.
const SURFACES = [
  { name: "background / foreground", className: "bg-background text-foreground" },
  { name: "card / card-foreground", className: "bg-card text-card-foreground" },
  { name: "popover / popover-foreground", className: "bg-popover text-popover-foreground" },
  { name: "muted / muted-foreground", className: "bg-muted text-muted-foreground" },
  { name: "accent / accent-foreground", className: "bg-accent text-accent-foreground" },
  { name: "sidebar / sidebar-foreground", className: "bg-sidebar text-sidebar-foreground" },
  { name: "primary / primary-foreground", className: "bg-primary text-primary-foreground" },
  { name: "secondary / secondary-foreground", className: "bg-secondary text-secondary-foreground" },
];

const STATUS = [
  {
    name: "success",
    solid: "bg-success text-success-foreground",
    subtle: "bg-success-subtle text-success-text",
  },
  {
    name: "warning",
    solid: "bg-warning text-warning-foreground",
    subtle: "bg-warning-subtle text-warning-text",
  },
  {
    name: "destructive",
    solid: "bg-destructive text-destructive-foreground",
    subtle: "bg-destructive-subtle text-destructive-text",
  },
  {
    name: "info",
    solid: "bg-primary text-primary-foreground",
    subtle: "bg-info-subtle text-info-text",
  },
];

export function Foundations() {
  return (
    <>
      <Section id="colour" title="Colour">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {SURFACES.map((s) => (
            <li
              key={s.name}
              className={`flex h-16 flex-col justify-between rounded-lg border p-2.5 ${s.className}`}
            >
              <span className="text-sm font-medium">Aa</span>
              <span className="truncate text-xs">{s.name}</span>
            </li>
          ))}
        </ul>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {STATUS.map((s) => (
            <li key={s.name} className="flex flex-col gap-1">
              <span className={`rounded-md px-2.5 py-1.5 text-sm font-medium ${s.solid}`}>
                {s.name} solid
              </span>
              <span className={`rounded-md px-2.5 py-1.5 text-sm ${s.subtle}`}>
                {s.name} subtle
              </span>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">
          Focus ring, border and input lines:{" "}
          <span className="rounded-sm px-1 ring-2 ring-ring">ring</span>{" "}
          <span className="rounded-sm border px-1">border</span>{" "}
          <span className="rounded-sm border border-input px-1">input</span>
        </p>
      </Section>
      <Section id="type" title="Typography">
        <Row label="Page title · 18/600">
          <span className="text-lg font-semibold tracking-tight">Platform API</span>
        </Row>
        <Row label="Section heading · 14/600">
          <span className="text-sm font-semibold tracking-tight">Assigned to me</span>
        </Row>
        <Row label="Body · 14/400">
          <span className="text-sm">
            Invitation emails link to the wrong workspace after a rename.
          </span>
        </Row>
        <Row label="Table text · 13/400">
          <span className="text-[13px]">Rotate JWT signing keys without logging users out</span>
        </Row>
        <Row label="Label · 12/500 muted">
          <span className="text-xs font-medium text-muted-foreground">Assignee</span>
        </Row>
        <Row label="Keys and IDs · mono">
          <span className="font-mono text-xs">API-142</span>
          <span className="font-mono text-xs text-muted-foreground">
            0190c7e0-8a72-7888-ac3f-b9d1a34d6ca0
          </span>
        </Row>
        <Row label="Numbers · tabular">
          <span className="text-sm tabular-nums">1,500 req/s · 11.5h · v12 · Dec 15</span>
        </Row>
      </Section>
    </>
  );
}
