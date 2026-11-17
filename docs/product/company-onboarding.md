# Signup and company onboarding

## Signup (public page)
Fields: full name, work email, mobile number (+92, store E.164), password, accept Terms and Privacy.
Creates an unverified owner and a draft tenant. Protect with CAPTCHA and rate limits.

## Verification (before company creation)
- Email: 6-digit code or link. Mobile: 6-digit SMS code.
- Codes are hashed, single use, expire in 10 minutes, max 5 attempts, 60-second resend cooldown, hourly and daily caps per user, per IP and per number. SMS only to +92 by default (super user can allow other countries).
- Until both are verified the user can only see verification screens.
- Login works with email or phone plus password.
- SMS provider sits behind an interface (`SmsProvider`). In development use a console provider.

## Company creation wizard (multi-step form)
Show "Step 3 of 10". Buttons: Back, Save and Exit, Save and Continue. Save progress on the server after every step (`onboarding_progress`) so the owner can resume on any device. Validate each step with shared Zod schemas. Optional steps can be skipped. Review step lets the owner jump back to any step. Everything is editable later in Settings.

| Step | Content |
|---|---|
| 1 Company basics | Legal name, brand name, business type, industry, size, NTN, STRN, registration number, website |
| 2 Contact and addresses | Head office, phone, email, default billing and shipping address, branches (optional) |
| 3 Regional and tax | Base currency (PKR), extra currencies, fiscal year start, timezone, date and number format, sales tax and withholding defaults |
| 4 Branding and look | Logo (PNG/JPG/WebP only), company name display, basic UI choices (text size, density), see `company-ui-settings.md` |
| 5 Document templates | Quotation, invoice, delivery note, PO: header, footer, terms, bank details, signature, live preview |
| 6 CRM settings | Pipeline stages, sources, loss reasons, units, payment terms, number prefixes, quotation validity, discount approval limits |
| 7 Hierarchy and roles | Pick a default hierarchy template, rename/add/remove levels, review default roles. See `roles-and-hierarchy.md` |
| 8 Invite users | Email, role, reports-to. Respects the package seat limit |
| 9 Package and billing | Package comparison, bank transfer instructions, upload proof now or later |
| 10 Review and finish | Summary with edit links. Finish activates the tenant |

On finish: tenant becomes ACTIVE, owner role assigned, default roles, hierarchy, chart of accounts, pipeline and number series are seeded, welcome email sent, My Desk opens with an onboarding checklist.

## Rules
- The wizard is data-driven: steps are defined in one config, not scattered through the UI.
- Free package works immediately. Paid package stays on Free limits until payment is verified.
- Unverified signups are purged after 7 days. Reminders for unfinished wizards at 3, 7, 14 days.
- Assisted onboarding: platform staff can create a tenant and invite the owner. The owner still verifies and completes the wizard.
