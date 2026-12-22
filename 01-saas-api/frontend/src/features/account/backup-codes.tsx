import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";

import { copyText } from "@/components/states/copy-text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";

/** A plain text file, made in memory and handed to the browser's download. Nothing is stored. */
function download(codes: string[]) {
  const text = `Docket backup codes\nEach code works once, in place of a code from your authenticator app.\n\n${codes.join("\n")}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "docket-backup-codes.txt";
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Backup codes, shown once (the API keeps only their hashes). Goes inside a dialog that
 * ignores Escape and outside clicks: "Done" is the only way out, after "I've saved them".
 * The caller holds the codes in component state and drops them in `onDone`.
 */
export function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Save your backup codes</DialogTitle>
        <DialogDescription>
          If you lose your phone, each code signs you in once instead of a code from the app. Keep
          them somewhere safe, like a password manager. They won't be shown again.
        </DialogDescription>
      </DialogHeader>
      <ul
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border bg-muted p-3 font-mono text-sm select-all"
      >
        {codes.map((code) => (
          <li key={code} className="break-all">
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => {
            copyText(codes.join("\n"), () => {
              setCopied(true);
            });
          }}
        >
          {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {copied ? "Copied" : "Copy codes"}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            download(codes);
          }}
        >
          <DownloadIcon data-icon="inline-start" />
          Download
        </Button>
      </div>
      <Field orientation="horizontal">
        <Checkbox
          id="backup-codes-saved"
          checked={saved}
          onCheckedChange={(next) => {
            setSaved(next === true);
          }}
        />
        <FieldLabel htmlFor="backup-codes-saved">
          I've saved them somewhere safe. They won't be shown again.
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
