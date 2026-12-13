import type { FieldValues, Path, UseFormReturn } from "react-hook-form";

import { problemMessage } from "@/components/states/notify-problem";
import { isApiProblem } from "@/lib/api/problem";

/** Where a known error code goes in a form, and what it says there. */
export type CodeMessage<T extends FieldValues> =
  { field: Path<T>; message: string } | { root: string };

export type CodeMessages<T extends FieldValues> = Partial<Record<string, CodeMessage<T>>>;

/**
 * `errors.root.server.type` tells the root error box whether the message is the form's own
 * copy for a known code ("known"), or the general words for a problem the form didn't
 * expect ("problem"), which is when the correlation ID is worth showing.
 */
export type RootErrorType = "known" | "problem";

/**
 * Puts a failed submit's error where the user will see it: a known code on its field or as
 * the form's message, the server's field errors (422) on their fields, anything else as the
 * form's message. Focuses the first field it marked.
 */
export function applyServerErrors<T extends FieldValues>(
  form: UseFormReturn<T>,
  error: unknown,
  messages: CodeMessages<T> = {},
): void {
  if (!isApiProblem(error)) {
    form.setError("root.server", {
      type: "problem" satisfies RootErrorType,
      message: "Something went wrong. Try again.",
    });
    return;
  }

  const known = messages[error.code];
  if (known && "field" in known) {
    // The code as the type, so a field can add a next step ("Sign in instead").
    form.setError(known.field, { type: error.code, message: known.message }, { shouldFocus: true });
    return;
  }
  if (known) {
    form.setError("root.server", { type: "known" satisfies RootErrorType, message: known.root });
    return;
  }

  // 422 VALIDATION_ERROR: the server's zod paths, request part first ("body.email").
  const values = form.getValues();
  let first: Path<T> | undefined;
  for (const fieldError of error.errors) {
    if (!fieldError.field.startsWith("body.")) continue;
    const name = fieldError.field.slice("body.".length);
    if (!(name in values)) continue; // not a field in this form
    form.setError(name as Path<T>, { type: "server", message: fieldError.message });
    first ??= name as Path<T>;
  }
  if (first) {
    form.setFocus(first);
    return;
  }

  const { title, detail } = problemMessage(error);
  form.setError("root.server", {
    type: "problem" satisfies RootErrorType,
    message: detail ? `${title}. ${detail}` : title,
  });
}
