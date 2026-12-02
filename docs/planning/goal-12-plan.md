# Goal 12 plan: users and teams

Branch `feat/users-and-teams`. Antigravity started the API (create, edit, activate/deactivate users, seat usage); Claude Code finishes it (2026-11-26).

## Decisions
- **Invite, not admin-set passwords.** The admin enters name, email, role, manager and department. The person gets an email link (valid 7 days, single use, token in the URL fragment) and chooses their own password under the normal password rules. The admin never knows anyone's password. Follows docs/product/company-onboarding.md step 8 ("Invite users: email, role, reports-to").
- **Seats count active and invited users**, checked inside the same locked transaction as the invite, so parallel invites cannot pass the package limit.
- **People added by a team manager report to that manager** (otherwise the manager could not see them). Only people with company-wide access choose any manager, level or department.
- **Nobody edits, deactivates or re-invites someone with more access than themselves**; only owners act on owners; nobody deactivates themselves; the company keeps one active owner.
- Invites entered in the setup wizard (step 8) are sent when the wizard finishes, as far as seats allow.

## Work
1. API: invitations table and accept-invite endpoint; fix seat race; manager default; "no one more powerful" check on edit and status; resend and cancel invite.
2. Wizard finish sends step 8 invites.
3. Web: Team page (list, invite, edit, roles, manager, department, deactivate/reactivate with confirmation, seat usage) and Accept invitation page.
4. Tests: permission denied, other company, seat limit (also in parallel), invite single use/expiry, escalation, owner protection. Security review.
