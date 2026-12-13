import { StatusRail } from "@/components/status-rail";
import { EllipsisIcon, InfoIcon } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { Row, Section } from "./section";

function TypeToConfirmDelete() {
  const [typed, setTyped] = useState("");
  return (
    <AlertDialog
      onOpenChange={() => {
        setTyped("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="destructive">Delete project</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete Platform API?</AlertDialogTitle>
          <AlertDialogDescription>
            Its 12 tasks move to the trash and can be restored for 30 days. Type the project key{" "}
            <span className="font-mono">API</span> to confirm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Input
          aria-label="Project key"
          autoComplete="off"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={typed !== "API"}>
            Delete project
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function Overlays() {
  return (
    <Section id="overlays" title="Overlays">
      <Row label="Dialog">
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Rename project</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Rename project</DialogTitle>
              <DialogDescription>
                The key API stays the same, so task links keep working.
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="ui-project-name">Name</FieldLabel>
                <Input id="ui-project-name" defaultValue="Platform API" />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Cancel</Button>
              </DialogClose>
              <Button>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Row>
      <Row label="Type-to-confirm">
        <TypeToConfirmDelete />
      </Row>
      <Row label="Side sheet">
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline">Open API-142</Button>
          </SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Rotate JWT signing keys without logging users out</SheetTitle>
              <SheetDescription>
                <span className="font-mono">API-142</span> · In progress · v7
              </SheetDescription>
            </SheetHeader>
            <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-3 px-4 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                <StatusRail status="IN_PROGRESS" />
              </dd>
              <dt className="text-muted-foreground">Priority</dt>
              <dd className="font-medium text-destructive-text">Urgent</dd>
              <dt className="text-muted-foreground">Assignee</dt>
              <dd>Priya Raman</dd>
              <dt className="text-muted-foreground">Due</dt>
              <dd className="tabular-nums">Dec 15</dd>
              <dt className="text-muted-foreground">Estimate</dt>
              <dd className="tabular-nums">6h</dd>
            </dl>
            <p className="px-4 text-sm text-pretty">
              Keep the old public key in the JWKS for one token lifetime after rotation, so tokens
              signed before the switch still verify.
            </p>
          </SheetContent>
        </Sheet>
      </Row>
      <Row label="Menu, popover, tooltip">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Task actions">
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuGroup>
              <DropdownMenuItem>
                Copy link<DropdownMenuShortcut>Ctrl L</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem>Assign to me</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem variant="destructive">Delete task</DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline">Version history</Button>
          </PopoverTrigger>
          <PopoverContent>
            <PopoverHeader>
              <PopoverTitle>Version 7</PopoverTitle>
              <PopoverDescription>
                Edited by Priya Raman 2 hours ago. Each save bumps the version.
              </PopoverDescription>
            </PopoverHeader>
          </PopoverContent>
        </Popover>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="About versions">
              <InfoIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Edits never overwrite each other silently.</TooltipContent>
        </Tooltip>
      </Row>
    </Section>
  );
}
