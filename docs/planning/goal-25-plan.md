# Goal 25 — Security review and testing

1. Use Graphify to trace the existing company and platform authorization paths, tenant context, bank-transfer proof review, and accounting posting and reversal code. Compare them against the security baseline and the approved money and access rules.
2. Check the PostgreSQL role and RLS inventory with the isolated test harness. Review object-level access, role and package checks, and permission changes across company and platform routes.
3. Review bank-transfer review, receipts and payables for duplicate or concurrent changes. Verify that accounting rejects invalid, out-of-scope and locked-period changes and preserves exact, balanced entries.
4. Record findings and fix confirmed discrepancies with focused defensive regression tests. Bring any unresolved access model or accounting policy decision to the owner before changing it.
5. Run PostgreSQL, API, feature and frontend suites, production dependency audit, lint and portal builds. Refresh Graphify and update the tracker after verification.

The existing payment submission flow rejects unmanaged proof paths. A managed upload and reviewer download flow is proposed separately in open decision 91.
