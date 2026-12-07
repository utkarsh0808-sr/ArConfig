# ArConfig – Comparison key fix + Admin features (on top of the 4 Dec code)

Built directly on the code you sent on 4 Dec (`ArConfig_Final-main`). **Nothing was removed.**
`.env`, `.env.backup`, Firebase setup, credentials, the OTP endpoints and service,
`config.js`, `package.json` / lock files, your backup folders and your own changes
(Line Types key, plan-size limit, diagnostics, `MIGRATION_PLAN_TOO_LARGE`) are all
kept exactly as they were.

How to apply: copy the contents of `ArConfig_changed_files.zip` over your project
folder (same folder structure; files are overwritten or added). No `npm install`
needed: no new packages.

Tests: backend 36 passing (your 23 + 13 new). Frontend production build passes.

---

## 1. The comparison key fix (the 1242 blocking issues)

**Cause.** For tasks without a defined key, `inferComparisonKeys()` tried patterns
such as `["FlexfieldCode","ContextCode","SegmentCode"]` and accepted any column
whose name *ended with* that text, with only 2 of 3 found. For Account Rules
(`XLA_ADR_RULE`) it picked **Key Flexfield Code** (always empty) + **Amb Context
Code** (`DEFAULT`) + **Flexfield Segment Code** (`SEGMENT3`) and never the rule's
own code, so many rules shared one key: `:: | DEFAULT | SEGMENT3`.

**Verified on your real DEV data** (Account Rules, 644 records in 4 datasets):
- Your code as received: **34 duplicate-key collisions**, with the same keys as your error.
- With this fix: **0**.
- Descriptive Flexfields: 0 collisions.

| File | Change |
|---|---|
| `backend/src/configurationRegistry.js` | Pattern keys need an **exact** column match and all columns present (`exactHeader`). Defined keys for **Account Rules** (Application Short Name + Amb Context Code + Segment Rule Type Code + Segment Rule Code; + Language / User Sequence on child datasets) and **Descriptive Flexfields** (Application ID + Flexfield Code + Context Code + Segment Code). Registry is looked up by task code, then name. Language added to the key for translation datasets. Table-qualified keys (your `PO_LINE_TYPE.LineTypeCode`) also match the plain column. Oracle internal IDs ignored for inventory orgs / subinventories; Locators keyed by Locator Value. Your Line Types entry and commented history are unchanged. |
| `backend/src/keyResolver.js` (new) | Safety net for any task: if a key is still not unique, adds the column that separates the records, using rows from **both** environments (never dates, empty, audit or description columns). Unique keys are left as they are. |
| `backend/src/headerUtils.js` (new) | Repeated Oracle column names (`User Sequence`, `User Sequence #2`) no longer overwrite each other. |
| `backend/src/normalizationService.js` | Uses the two files above. |
| `backend/src/controllers/comparisonController.js`, `completeComparisonController.js` | Source and target use one shared key set. |
| `backend/src/migrationService.js` | Same shared key set during Validate. Your plan-size and diagnostic code kept. |

## 2. Admin dashboard and the other features added earlier

| File | Change |
|---|---|
| `backend/src/models/User.js`, `userService.js`, `controllers/adminController.js`, `routes/admin.js` (new) | Admin page API: approve / decline / activate / deactivate users, make admin, approve / revoke devices, audit list. Deactivate ends the user's sessions and disables them in Firebase. |
| `backend/src/firebaseAdmin.js` | `verifyApprovedFirebaseUser` kept; added `verifyFirebaseIdentity` and `setFirebaseDisabled`. |
| `backend/src/controllers/authController.js`, `routes/auth.js` | `request-otp` / `verify-otp` kept. `firebase-login` registers the user and returns a device challenge; `login` checks user status + approved device + Oracle access; new `me`, `logout`. Sign-in endpoints rate limited. |
| `backend/src/models/Session.js`, `sessionStore.js` | Sessions stored in MongoDB (encrypted Oracle connection, survives restarts). |
| `backend/src/models/LoginChallenge.js`, `deviceService.js`, `frontend/src/deviceKey.js` (new) | One-laptop-per-user device approval (browser key, admin approves new devices). IP recorded. |
| `backend/src/middleware/requireSession.js`, `rateLimit.js` (new), `backend/server.js` | All API routes except health and sign-in need a session; status and device re-checked each call. Your DNS lines and worker setup unchanged. |
| `backend/src/accessCheck.js` (new) | Oracle access check at login (browse / export / import). |
| `backend/src/outputCleanup.js` (new) | Deletes old reports and GridFS packages after the retention days. |
| `extractionController.js`, `completeSetupController.js`, `setupController.js`, `reportController.js`, `extractionProgress.js`, `migrationProgress.js`, `migrationController.js` | Data and progress visible only to their owner. |
| `migrationService.js`, `setupTaskImportService.js`, `migrationReport.js` | Execute runs once at a time, a re-run retries only failed tasks, "completed with warnings" flagged, EXECUTION sheet with Oracle Process IDs, protected production hosts, audit rows saved. |
| `extractors/subinventories.js` | Org code escaped in the Oracle filter. |
| `errors.js` | New codes added; your `MIGRATION_PLAN_TOO_LARGE` kept. |
| `frontend/src/components/AdminView.js` (new), `App.js`, `App.css` | Admin page in the sidebar for admins, device step at login, Oracle access notes, return to sign-in on session end. Rest of `App.js` unchanged. |
| `backend/.env.example` | New optional settings appended (nothing removed). Add them to your `.env` if you want to change the defaults. |
| `backend/test/keyResolver.test.js`, `authAndIsolation.test.js` (new) | Tests. |

**Behaviour to know:** users listed in `ADMIN_EMAILS` (default `automations@arctrs.com`, as before)
are approved admins and their first browser is approved automatically. Anyone
else signs up and waits for approval on the new Admin page. Set
`DEVICE_BINDING=off` in `.env` if you want to test without device approval.
