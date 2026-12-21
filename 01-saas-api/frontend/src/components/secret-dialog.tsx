import { CheckIcon, CopyIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { copyText } from "@/components/states/copy-text";

/**
 * Shows a secret the API returns once (an access token, a webhook signing secret). It only
 * closes through "Done", after "I've saved it" is ticked: Escape and clicks outside are
 * ignored. The caller holds the secret in component state and drops it in `onDone`.
 */
export function SecretDialog({
  secret,
  title,
  description,
  label,
  onDone,
  restoreFocus,
}: {
  /** Null: closed. */
  secret: string | null;
  title: string;
  description: ReactNode;
  /** What the secret is, for the copy button and the code block ("token"). */
  label: string;
  onDone: () => void;
  /** Where focus goes after closing: what opened it is usually gone (a form dialog). */
  restoreFocus: () => void;
}) {
  return (
    <Dialog open={secret !== null}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        className="sm:max-w-lg"
      >
        {/* Mounted per secret (closing in between): each starts unticked and uncopied. */}
        {secret !== null && <SecretBody {...{ secret, title, description, label, onDone }} />}
      </DialogContent>
    </Dialog>
  );
}

function SecretBody({
  secret,
  title,
  description,
  label,
  onDone,
}: {
  secret: string;
  title: string;
  description: ReactNode;
  label: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <code
          aria-label={`The ${label}`}
          className="rounded-md border bg-muted p-3 font-mono text-sm break-all select-all"
        >
          {secret}
        </code>
        <Button
          variant="outline"
          className="self-start"
          onClick={() => {
            copyText(secret, () => {
              setCopied(true);
            });
          }}
        >
          {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {copied ? "Copied" : `Copy ${label}`}
        </Button>
      </div>
      <Field orientation="horizontal">
        <Checkbox
          id="secret-saved"
          checked={saved}
          onCheckedChange={(next) => {
            setSaved(next === true);
          }}
        />
        <FieldLabel htmlFor="secret-saved">
          I've saved it somewhere safe. It won't be shown again.
        </FieldLabel>
      </Field>
      <DialogFooter>
        <Button disabled={!saved} onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
