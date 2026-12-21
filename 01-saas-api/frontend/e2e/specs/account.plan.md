# Account (M15 part 1)

The account pages: name, password, security log and deleting the account.

Seed: a fresh account. For deleting, an account that owns no workspace.

## 1. name-password-and-log

File: `tests/account/profile-and-password.spec.ts`

1. The user opens Your account from the user menu, renames to "E2E Renamed", saves.
   - expect: "Name saved"; the user menu shows the new name.
2. Security: a wrong current password.
   - expect: "That isn't your current password"; still signed in.
3. Security: the right current password and a new one (another device signed in first).
   - expect: "Password changed. Your other devices were signed out."; still on the page,
     the form cleared; the other device's token is refused.
4. Reload.
   - expect: still signed in. (The old password is refused and the new one accepted:
     checked through the API.)
5. Activity.
   - expect: the "Security log" list has "Password changed" and "Signed in".

## 2. delete-account

File: `tests/account/delete.spec.ts`

1. Profile › Delete account…, the email in capitals, a wrong password.
   - expect: "That isn't your password."; the dialog stays open.
2. The right password.
   - expect: "Your account was deleted"; signing in with it fails.
