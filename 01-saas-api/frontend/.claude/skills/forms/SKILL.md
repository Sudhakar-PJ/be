---
name: forms
description: Forms in this app (react-hook-form + zod + shadcn Field), input attributes, submit and pending states, mapping the API's RFC 9457 errors onto fields, Idempotency-Key on creates, password re-entry (REAUTH_REQUIRED) and show-once secrets. Use when building or changing any form, dialog with inputs, or settings page.
---

# Forms

Every form in this app is the same shape: a zod schema, `useForm` with `zodResolver`, shadcn `Field` components for layout and state, a TanStack Query mutation for submit, and one error mapper that puts server errors where the user will see them. Component rules for `Field`, `InputGroup`, `ToggleGroup` and `FieldSet` live in the `shadcn` skill (`rules/forms.md`); this skill is the wiring.

Sources: `BACKEND_INTEGRATION_NOTES.md` (§2 errors, §6 re-auth, §9 idempotency, §11–12 secrets), the backend's `src/lib/apiError.ts` and `src/middleware/errorHandler.ts`, and the web interface guidelines for form behaviour.

## The shape

```tsx
const schema = z.object({
  name: z.string().trim().min(1, 'Enter a project name').max(120),
  key: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/, 'Use 2–10 capital letters or digits'),
})
type Values = z.infer<typeof schema>

function CreateProjectForm({ onDone }: { onDone: () => void }) {
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { name: '', key: '' } })
  const idempotencyKey = useRef(crypto.randomUUID())        // one per user action
  const create = useCreateProject()                          // useMutation, see "Submit"

  const onSubmit = form.handleSubmit(values =>
    create.mutateAsync({ values, idempotencyKey: idempotencyKey.current })
      .then(onDone)
      .catch(error => applyServerErrors(form, error))
  )

  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <Controller
          name="name"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid || undefined}>
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input {...field} id="project-name" autoComplete="off" aria-invalid={fieldState.invalid} />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        {/* key field the same way */}
      </FieldGroup>
      <FormRootError form={form} />
      <Button type="submit" disabled={create.isPending}>
        {create.isPending && <Spinner data-icon="inline-start" />}
        Create project
      </Button>
    </form>
  )
}
```

- **One zod schema per form**, next to the form. Its limits match the API's (read them from the OpenAPI types; when the backend has a limit the form doesn't, that's a bug). The schema is also the source of `Values`.
- **`Controller` + shadcn `Field`** for every control. `data-invalid` on `Field`, `aria-invalid` on the control, `FieldError` under it. Uncontrolled `register` is fine for plain `Input`s; `Select`, `Switch`, `Checkbox`, `RadioGroup`, `InputOTP` and `Combobox` need `Controller`.
- **`noValidate` on `<form>`** so zod, not the browser, owns the messages.
- **Validation timing:** the default (`mode: 'onSubmit'`, then re-validate on change) — errors appear after the first submit and clear as the user fixes them. Don't validate on every keystroke before the first submit.

## Inputs

- **Every input has a visible `FieldLabel`** tied by `htmlFor`/`id` (`className="sr-only"` only when the context makes it obvious, like a search box with an icon).
- **`name`, `autoComplete`, `type` and `inputMode` are set right:** `type="email" autoComplete="email"`, `autoComplete="current-password"` on sign-in, `"new-password"` on sign-up and reset, `autoComplete="one-time-code" inputMode="numeric"` on TOTP. `autoComplete="off"` only on fields that aren't personal data (project names, task titles).
- **Paste always works.** No `onPaste` blocking, including on password and code fields.
- **`spellCheck={false}`** on emails, codes, usernames, keys and URLs.
- **Inputs are at least 16px font-size** so iOS doesn't zoom on focus.
- **Placeholders show an example and end with `…`** (`acme-corp…`); they never replace a label.

## Submit and pending state

- **The submit button stays enabled until the request starts**, then shows a `Spinner` and is `disabled` while `isPending`. Never disable it because the form is invalid; submitting is how the user finds out what's wrong.
- **Focus moves to the first invalid field** on a failed submit. react-hook-form does this for client-side errors (`shouldFocusError`, on by default); after server errors, `applyServerErrors` focuses the first field it set.
- **Errors are inline**, next to the field. A toast is only for errors that don't belong to a field, and even then the form keeps a root error visible.
- **Unsaved changes are protected.** When `formState.isDirty`, leaving the route asks first (TanStack Router `useBlocker`, plus `beforeunload` for tab close). Successful submit resets the form so the guard stops.
- **Submit labels name the action** ("Create project", "Save changes"), and the success toast confirms it in the past tense ("Project created").

## Server errors

The API returns RFC 9457 problem details (`application/problem+json`):

```ts
{ type, title, status, detail, instance, code, correlationId?, errors?: { field: string; message: string }[] }
```

- **Validation failures are `422` with `code: "VALIDATION_ERROR"`.** `errors[].field` is the zod path on the backend *including the request part*: `"body.email"`, `"body.customFields.priority"`, `"query.limit"`. (The integration notes say 400; the backend's `errorHandler.ts` sends 422.) Some `400`s from services also carry `errors[]`.
- **Branch on `code`, never on `title` or `detail` text.**

One mapper, shared by every form:

```ts
function applyServerErrors<T extends FieldValues>(form: UseFormReturn<T>, error: unknown) {
  if (!isApiProblem(error)) throw error                       // type guard from the API client (api-session skill)

  const fieldErrors = (error.errors ?? []).filter(e => e.field.startsWith('body.'))
  let first: Path<T> | undefined
  for (const e of fieldErrors) {
    const name = e.field.slice('body.'.length) as Path<T>
    if (!(name in form.getValues())) continue                  // not a field in this form
    form.setError(name, { type: 'server', message: e.message })
    first ??= name
  }
  if (first) return form.setFocus(first)

  // Not tied to a field: a known code gets its own message, anything else shows detail + correlation ID.
  form.setError('root.server', {
    type: error.code,
    message: messageForCode(error.code) ?? error.detail,
  })
}
```

- **Known codes get specific copy, placed where they help.** `PROJECT_KEY_ALREADY_EXISTS` → on the `key` field. `EMAIL_ALREADY_EXISTS` (409, sign-up) → on the email field with a "Sign in instead" link. `INVALID_MFA_CODE` / `MFA_CODE_REPLAYED` / `INVALID_BACKUP_CODE` → on the code field. `INVALID_CREDENTIALS` on sign-in → root error "Email or password is incorrect" (never say which). `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` (422) means the key was reused with a changed body: generate a new key and resubmit once.
- **Errors that aren't the form's** (expired session, forced sign-out, workspace policy 403s, 429, 503) are handled centrally by the API client before they reach the form (see `api-session`). The form only sees what's left.
- **Root errors show the `correlationId`** with a copy action, so support can find the request.

## Creates: Idempotency-Key

Create endpoints for projects, tasks, access tokens and webhooks accept an `Idempotency-Key` header (§9):

- **One UUID per user action**, created when the form opens (or when the user starts the action), reused for every retry of that action, including automatic retries after a network error or timeout. A new action (the form opened again, "create another") gets a new key.
- The backend replays only `2xx` responses. After a `4xx`, fix the input and retry **with the same key**; the backend released it.
- `409 IDEMPOTENCY_IN_FLIGHT`: the first attempt is still running. Wait and retry with the same key; don't show it as an error.

## Updates: version conflicts

Task edits send the task's `version` (§9). A `409 TASK_CONCURRENCY_CONFLICT` or `412 PRECONDITION_FAILED` means someone else changed it: refetch, show the user their values next to the current ones, and let them choose. Never resend the old version, and never overwrite silently.

## Partial updates that merge

`PATCH /tasks/{id}` merges `customFieldValues` into the stored object (`||` in SQL). Send only
the keys that changed, `null` to clear one; never echo stored keys back (a key whose field was
deleted fails the whole request with `UNKNOWN_CUSTOM_FIELD`). Check how the backend applies a
nested object before deciding whether to send the full set or a diff.

## Invitation links

`POST /tenants/{id}/invitations` returns the raw `inviteToken` (also emailed). The members
page offers "Copy invite link" once, from component state, for an email that doesn't arrive;
treat it like a show-once secret for storage (never the query cache, URL or logs), without
the confirm dialog: it only works for the invited address.

## Sensitive flows

Read [references/sensitive-flows.md](references/sensitive-flows.md) when a form needs the current password (`REAUTH_REQUIRED`), or shows a secret once (backup codes, TOTP secret/QR, `whsec_` webhook secret, access token).
