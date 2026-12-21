# Members, roles and invitations (M11)

Owners manage who is in a workspace from Settings › Members: change a member's role, remove
them, and send or withdraw invitations. Admins see the list read-only; members and viewers
can't open the page. Accepting an invitation is covered by `tests/invitations/accept.spec.ts`.

Seed: an owner with a workspace "Harbor Labs", and a verified second account that joined it as
a Member (invited and accepted through the API). Needs the mail catcher (`npm run e2e:stack`).

## 1. owner-manages-members

File: `tests/members/manage.spec.ts`

1. The owner opens Settings › Members.
   - expect: the second account is listed, with a "Role of <name>" control showing Member.
2. The owner changes that role to Admin.
   - expect: "<name> is now an admin"; the control shows Admin; the API agrees (the member
     sees Admin in the workspace switcher after signing in, step 6).
3. The owner sends an invitation to a new address as Viewer.
   - expect: "Invitation sent to <address>"; the address is in "Pending invitations".
4. The owner withdraws it.
   - expect: "Invitation to <address> withdrawn"; "No pending invitations."
5. The owner removes the member after confirming ("Remove <name>?" › Remove member).
   - expect: "<name> was removed"; the name is gone from the list.

## 2. member-cannot-manage

File: `tests/members/permissions.spec.ts`

1. A Member signs in and opens Settings › Members by URL.
   - expect: "Only owners and admins can open this page".
2. An Admin signs in and opens Settings › Members.
   - expect: the list, "Only owners can change roles or remove members.", no role controls,
     and "Send invitation".
