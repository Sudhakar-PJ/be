import { PlusIcon, SettingsIcon, Trash2Icon } from "lucide-react";

import { StatusRail } from "@/components/status-rail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { TaskStatus } from "@/lib/api/types";
import { STATUS_LABEL } from "@/lib/task-labels";

import { Row, Section } from "./section";

const STATUSES = Object.keys(STATUS_LABEL) as TaskStatus[];

export function Controls() {
  return (
    <>
      <Section id="buttons" title="Buttons">
        <Row label="Variants">
          <Button>
            <PlusIcon data-icon="inline-start" />
            New task
          </Button>
          <Button variant="outline">Cancel</Button>
          <Button variant="secondary">Add filter</Button>
          <Button variant="ghost">Clear</Button>
          <Button variant="destructive">
            <Trash2Icon data-icon="inline-start" />
            Delete project
          </Button>
          <Button variant="link">View activity</Button>
        </Row>
        <Row label="Sizes">
          <Button size="xs">Extra small</Button>
          <Button size="sm">Small</Button>
          <Button>Default</Button>
          <Button size="lg">Large</Button>
          <Button size="icon" variant="outline" aria-label="Workspace settings">
            <SettingsIcon />
          </Button>
        </Row>
        <Row label="States">
          <Button disabled>Disabled</Button>
          <Button disabled>
            <Spinner data-icon="inline-start" />
            Saving…
          </Button>
        </Row>
      </Section>
      <Section id="status" title="Status and badges">
        <Row label="Status rail (signature)">
          <div className="flex flex-col gap-2 text-[13px]">
            {STATUSES.map((s) => (
              <StatusRail key={s} status={s} />
            ))}
          </div>
        </Row>
        <Row label="Badges">
          <Badge>Owner</Badge>
          <Badge variant="secondary">Member</Badge>
          <Badge variant="outline">Private</Badge>
          <Badge className="border-transparent bg-success-subtle text-success-text">
            Delivered
          </Badge>
          <Badge className="border-transparent bg-warning-subtle text-warning-text">Retrying</Badge>
          <Badge className="border-transparent bg-destructive-subtle text-destructive-text">
            Failed
          </Badge>
          <Badge className="border-transparent bg-info-subtle text-info-text">Pending</Badge>
        </Row>
        <Row label="Keyboard">
          <KbdGroup>
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
          <span className="text-sm text-muted-foreground">to search</span>
        </Row>
      </Section>
      <Section id="forms" title="Form controls">
        <FieldGroup className="max-w-md">
          <Field>
            <FieldLabel htmlFor="ui-title">Title</FieldLabel>
            <Input id="ui-title" defaultValue="Rotate JWT signing keys" />
          </Field>
          <Field data-invalid>
            <FieldLabel htmlFor="ui-key">Project key</FieldLabel>
            <Input id="ui-key" defaultValue="api" aria-invalid aria-describedby="ui-key-error" />
            <FieldError id="ui-key-error">
              Use 2–10 uppercase letters or digits, like API or CORE1.
            </FieldError>
          </Field>
          <Field data-disabled>
            <FieldLabel htmlFor="ui-email">Email</FieldLabel>
            <Input id="ui-email" defaultValue="priya@harborlabs.dev" disabled />
            <FieldDescription>Your email can't be changed here.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ui-description">Description</FieldLabel>
            <Textarea id="ui-description" placeholder="What needs to happen, and why?" rows={3} />
          </Field>
          <Field>
            <FieldLabel htmlFor="ui-priority">Priority</FieldLabel>
            <Select defaultValue="HIGH">
              <SelectTrigger id="ui-priority" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="URGENT">Urgent</SelectItem>
                  <SelectItem value="HIGH">High</SelectItem>
                  <SelectItem value="MEDIUM">Medium</SelectItem>
                  <SelectItem value="LOW">Low</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-center gap-2">
            <Checkbox id="ui-notify" defaultChecked />
            <Label htmlFor="ui-notify">Email me when I'm assigned</Label>
          </div>
        </FieldGroup>
      </Section>
    </>
  );
}
