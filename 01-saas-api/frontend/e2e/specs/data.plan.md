# Trash and export (M14)

Deleted tasks and projects wait in Settings › Trash, where owners and admins restore them.
Owners export the whole workspace as one NDJSON file.

Seed: an owner with a workspace "Harbor Labs" and a project "Platform API" (key API) holding
the task "Fix the login bug".

## 1. trash-and-restore-a-task

File: `tests/data/trash.spec.ts`

1. The owner opens the task from the list and moves it to the trash.
   - expect: "API-1 moved to the trash"; the task is gone from the list.
2. Settings › Trash.
   - expect: the "Trash" list has "Fix the login bug".
3. Restore Fix the login bug.
   - expect: "Fix the login bug restored"; "The trash is empty".
4. Open (from the toast).
   - expect: the task opens as a page, with its title in the Title field; the API lists it
     again.

## 2. export-the-workspace

File: `tests/data/export.spec.ts`

1. Settings › Export, Export workspace. (The test hides `showSaveFilePicker`, so Chromium
   takes the download path that every other browser takes; the native save dialog can't be
   driven.)
   - expect: a download named harbor-labs-export-<date>.ndjson; "Saved harbor-labs-export-…".
2. The file.
   - expect: every line is JSON; it contains the project "Platform API" and the task "Fix the
     login bug", and ends with the export's last line intact.
