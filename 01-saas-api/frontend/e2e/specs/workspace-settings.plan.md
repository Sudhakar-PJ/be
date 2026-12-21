# Workspace settings and custom fields (M12)

Owners and admins rename the workspace and read its security policies (read-only: the API
can't change them yet). Custom fields are created and deleted in Settings › Custom fields and
appear on the task form.

Seed: an owner with a workspace "Harbor Labs" and a project "Platform API" (key API).

## 1. rename-and-policies

File: `tests/settings/general.spec.ts`

1. The owner opens Settings › General, enters " Harbor Labs EU " and saves.
   - expect: "Workspace renamed"; the workspace switcher shows "Harbor Labs EU".
2. The owner reloads.
   - expect: the name is still "Harbor Labs EU" (saved, not just shown).
3. The Security region.
   - expect: "These can't be changed in the app yet."
4. A one-letter name.
   - expect: "Use at least 2 characters"; nothing saved.

## 2. custom-field-lifecycle

File: `tests/settings/custom-fields.spec.ts`

1. The owner opens Settings › Custom fields.
   - expect: "No custom fields yet".
2. New field: Name "Environment" (key fills in as "environment"), Type Dropdown, options
   "staging" and "production", Required.
   - expect: "Field “Environment” created"; the list shows "Dropdown: staging, production" and
     "Required".
3. The owner opens the project and starts a new task.
   - expect: the New task form has an "Environment" field.
4. Back in Custom fields, Delete field Environment, confirm.
   - expect: "Field “Environment” deleted"; "No custom fields yet".
