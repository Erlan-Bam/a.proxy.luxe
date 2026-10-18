# Digiseller Payment Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an encrypted, administrator-only Digiseller callback audit with masked listing, explicit reveal, and non-crediting historical import, then deploy it from branches that contain the exact pre-change production revisions and can fast-forward each repository's `main`.

**Architecture:** The backend adds a dedicated Prisma audit model, a small AES-GCM/HMAC crypto boundary, a Digiseller provider client, and an audit state-machine service used by the existing callback plus new ADMIN-only endpoints. The admin app adds a third log tab whose list never receives plaintext and whose reveal response exists only in short-lived component state. Backend work starts from deployed commit `25e6e54`; admin work starts from deployed commit `9832a09`.

**Tech Stack:** NestJS 11, Prisma 6/PostgreSQL, TypeScript/Jest, Next.js 15/React 19, TanStack Query, Node test runner.

**Spec:** `docs/superpowers/specs/2026-10-18-digiseller-payment-audit-design.md`

## Global Constraints

- Never print, commit, log, or return production credentials, database URLs, provider tokens, full proxy credentials, or plaintext Digiseller codes outside the explicit ADMIN reveal response.
- The public payment-history API must not expose audit data or full codes.
- A duplicate callback must not increase a balance twice; `(Payment.inv, Payment.method)` remains the financial idempotency boundary.
- Historical import is read-only with respect to `Payment` and `User.balance`.
- Unique-code provider responses and decrypted codes must not enter the in-memory provider-read cache.
- Database integration tests use only a separate disposable database; never set `ADMIN_LOG_TEST_DATABASE_URL` or any test database URL to the Timeweb production database.
- Production runs one backend container because the application has background cron jobs.
- Schema changes are additive; rollback leaves the audit table and captured evidence intact.
- The dirty checkout at `/Users/yayzo/Documents/Spark/a.proxy.luxe` is never reset, rebased, or overwritten.

## Review Focus

- Two simultaneous deliveries of one valid code must create one financial payment and one balance increment; Task 5 adds a concurrent duplicate test.
- A callback arriving after a historical import must advance the existing audit to `CREDITED` without creating a second audit; Task 5 adds this transition test.
- A corrupt authentication tag or unsupported encryption version must fail reveal without leaking ciphertext or provider details; Task 2 adds both tests.
- A non-admin user with a valid JWT must receive `403` for list, reveal, and import; Task 6 adds controller authorization tests.
- Revealed plaintext must disappear on timeout, tab change, and row change and must not enter React Query cache; Task 7 adds reducer tests and verifies the component integration.

---

### Task 1: Reconcile the deployed backend line with `origin/main`

**Files:**
- Modify through merge resolution: `src/domains/v1/order/order.controller.ts`
- Modify through merge resolution: `src/domains/v1/order/order.controller.spec.ts`
- Modify through merge resolution: `src/domains/v1/order/order.service.ts`
- Modify through merge resolution: `src/domains/v1/order/order.service.spec.ts`
- Verify auto-merged files: `package.json`, `scripts/verify-geo-build.cjs`, `src/domains/product/product.service.ts`, `src/domains/product/product.geo.spec.ts`, `src/data/geo.json`, `tsconfig.json`

**Interfaces:**
- Consumes: deployed backend commit `25e6e5443302fe775a9f9ab06561b556d25fadc6` and fetched `origin/main` at `a1e8fef6f02f4d3156bb56726aab02be19a73756`.
- Produces: one clean merge commit in `yayzo/digiseller-payment-audit` containing both histories, with `origin/main` as an ancestor and all deployed payment/provider fixes preserved.

- [ ] **Step 1: Record the production and remote-main identities**

Run read-only checks for the live Docker image, `git rev-parse origin/main`, `git rev-parse HEAD^`, and both `git merge-base --is-ancestor` directions. Expected: the live image is `provider-read-cache-25e6e54`, and the two histories currently diverge.

- [ ] **Step 2: Merge `origin/main` without rewriting either history**

Run: `git merge --no-ff origin/main -m "merge: align deployed backend with main"`

Expected: conflicts only in the four order controller/service files listed above.

- [ ] **Step 3: Resolve each order-log conflict as the deployed superset**

Keep separate order/payment pagination, `parseAdminLogQuery`, provider `orderId`/`orderNumber`, status validation, and the tests from the deployed line. Re-add any assertion unique to `origin/main` for global search or bundled geo behavior; do not discard either behavior by blindly taking an entire side.

- [ ] **Step 4: Verify the reconciled baseline**

Run targeted order controller/service tests, `npm run build`, and `git merge-base --is-ancestor origin/main HEAD`. Expected: tests/build pass and the ancestry command exits `0`.

- [ ] **Step 5: Commit the conflict resolution if Git did not create the merge commit automatically**

Commit message: `merge: align deployed backend with main`.

### Task 2: Add the unique-code cryptography boundary

**Files:**
- Create: `src/domains/v1/payment/digiseller-code-crypto.service.ts`
- Create: `src/domains/v1/payment/digiseller-code-crypto.service.spec.ts`
- Modify: `src/domains/v1/payment/payment.module.ts`

**Interfaces:**
- Consumes: `ConfigService.get<string>('DIGISELLER_AUDIT_ENCRYPTION_KEY')` containing exactly 32 base64-decoded bytes.
- Produces: `normalizeUniqueCode(value: unknown): string`, `protect(code: string): ProtectedDigisellerCode`, `fingerprint(code: string): string`, `decrypt(payload: EncryptedDigisellerCode): string`, and `mask(last4: string): string` on `DigisellerCodeCryptoService`.

- [ ] **Step 1: Write failing crypto tests**

Cover exact 16-character uppercase-hex validation, whitespace normalization, invalid length/character rejection, random ciphertext for repeated encryption, stable HMAC fingerprint, round-trip decryption, tampered ciphertext/IV/tag rejection, unsupported version rejection, and absence of plaintext from `ProtectedDigisellerCode`.

- [ ] **Step 2: Run the crypto spec and confirm it fails because the service does not exist**

Run: `npm test -- --runInBand src/domains/v1/payment/digiseller-code-crypto.service.spec.ts`

- [ ] **Step 3: Implement `DigisellerCodeCryptoService`**

Use HKDF-SHA-256 labels `digiseller-audit-encryption-v1` and `digiseller-audit-fingerprint-v1`, AES-256-GCM, a random 12-byte IV, base64 storage fields, HMAC-SHA-256 fingerprint, encryption version `1`, and mask format `••••••••••••ABCD`. Fail construction on a missing or incorrectly sized secret.

- [ ] **Step 4: Register the service and rerun the focused spec**

Expected: all crypto tests pass.

- [ ] **Step 5: Commit**

Commit message: `feat(payment): protect digiseller unique codes`.

### Task 3: Add the additive audit schema and persistence queries

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261018150000_add_digiseller_payment_audit/migration.sql`
- Create: `src/domains/v1/payment/digiseller-payment-audit.types.ts`
- Create: `src/domains/v1/payment/digiseller-payment-audit.repository.ts`
- Create: `src/domains/v1/payment/digiseller-payment-audit.repository.spec.ts`
- Modify: `src/domains/v1/payment/payment.module.ts`

**Interfaces:**
- Consumes: `ProtectedDigisellerCode` from Task 2 and `PrismaService`.
- Produces: `captureReceived`, `findByFingerprint`, `markVerified`, `markCredited`, `markFailed`, `list`, and `getEncryptedById` methods; `DigisellerAuditListItem` contains only masked/safe fields.

- [ ] **Step 1: Write failing repository projection and transition tests**

Assert that list queries never select ciphertext, IV, tag, or fingerprint; filters cover invoice, local/provider email, status, and received date; transitions write only allow-listed error codes; and a repeated fingerprint reuses one record.

- [ ] **Step 2: Run the repository spec and confirm failure**

Run: `npm test -- --runInBand src/domains/v1/payment/digiseller-payment-audit.repository.spec.ts`

- [ ] **Step 3: Add `DigisellerPaymentAuditStatus` and `DigisellerPaymentAudit` to Prisma**

Use the exact fields and indexes from the spec. Add a nullable `User.digisellerPaymentAudits` relation with `onDelete: SetNull`. Keep `Payment` unchanged.

- [ ] **Step 4: Add and review the SQL migration**

The migration creates only the enum, table, foreign key, unique fingerprint index, and invoice/user/status/time indexes. It must not alter or delete existing rows.

- [ ] **Step 5: Implement the repository with explicit safe projections**

Return numeric amounts as strings in API-facing DTOs and never spread a raw Prisma audit object into a response.

- [ ] **Step 6: Generate and validate Prisma artifacts, then rerun the focused spec**

Run `npx prisma format`, `npx prisma generate`, `npx prisma validate` with a non-production placeholder PostgreSQL URL, then the repository spec. Expected: all pass without connecting to production.

- [ ] **Step 7: Commit**

Commit message: `feat(payment): persist digiseller callback audits`.

### Task 4: Isolate the Digiseller provider verification client

**Files:**
- Create: `src/domains/v1/payment/digiseller-client.service.ts`
- Create: `src/domains/v1/payment/digiseller-client.service.spec.ts`
- Modify: `src/domains/v1/payment/payment.module.ts`

**Interfaces:**
- Consumes: `DIGISELLER_API_KEY`, Axios, and an exact validated unique code.
- Produces: `verifyUniqueCode(code: string): Promise<VerifiedDigisellerPurchase>` where the result has `inv`, `userId`, `amount`, `lang`, and optional `providerEmail`; provider failures become sanitized internal error codes.

- [ ] **Step 1: Write failing provider-client tests**

Assert login signature/timestamp request shape, purchase request shape, response parsing, missing option/user, non-positive amount, malformed invoice, authentication failure, timeout, and rejection classification. Assert no test error contains the code, token, or raw provider body.

- [ ] **Step 2: Run the client spec and confirm failure**

Run: `npm test -- --runInBand src/domains/v1/payment/digiseller-client.service.spec.ts`

- [ ] **Step 3: Implement `DigisellerClientService`**

Keep token and purchase responses in method scope only. Do not add either response to `ProviderReadCache`; log no code/token/body.

- [ ] **Step 4: Register the service and rerun the focused spec**

Expected: all provider-client tests pass.

- [ ] **Step 5: Commit**

Commit message: `refactor(payment): isolate digiseller verification`.

### Task 5: Implement the callback/import audit state machine

**Files:**
- Create: `src/domains/v1/payment/digiseller-payment-audit.service.ts`
- Create: `src/domains/v1/payment/digiseller-payment-audit.service.spec.ts`
- Modify: `src/domains/v1/payment/payment.controller.ts`
- Modify: `src/domains/v1/payment/payment.module.ts`
- Modify: `src/domains/v1/payment/payment.service.spec.ts`

**Interfaces:**
- Consumes: Tasks 2-4 plus `PaymentService.successfulPayment(userId, amount, 'DIGISELLER', inv)`.
- Produces: `handleCallback(code: unknown): Promise<DigisellerCallbackResult>` and `importHistorical(code: unknown): Promise<DigisellerAuditListItem>`.

- [ ] **Step 1: Write failing state-machine tests**

Cover invalid input before persistence/provider calls; `RECEIVED` persistence before provider access; `FAILED` sanitization; `VERIFIED` then `CREDITED`; already-`CREDITED` terminal short-circuit; retry from `FAILED`; import without payment/balance calls; callback after import; and simultaneous duplicate callbacks producing one `Payment` and one balance increment.

- [ ] **Step 2: Run the state-machine spec and confirm failure**

Run: `npm test -- --runInBand src/domains/v1/payment/digiseller-payment-audit.service.spec.ts`

- [ ] **Step 3: Implement `DigisellerPaymentAuditService`**

Persist before provider access, preserve terminal state, use only allow-listed errors, and treat the existing-payment P2002 result as financially credited. Import ends at `VERIFIED` and never calls `successfulPayment`.

- [ ] **Step 4: Replace inline Digiseller controller logic**

Validate before provider login, delegate to `handleCallback`, preserve the current success redirect and HTTP-200 failure contract, and remove all raw-code/provider-body logging.

- [ ] **Step 5: Run callback, state-machine, and payment-service specs**

Expected: all pass, including the existing idempotent payment test.

- [ ] **Step 6: Commit**

Commit message: `feat(payment): audit digiseller callbacks safely`.

### Task 6: Add ADMIN-only list, reveal, and import endpoints

**Files:**
- Create: `src/domains/v1/payment/dto/digiseller-audit-query.dto.ts`
- Create: `src/domains/v1/payment/dto/import-digiseller-code.dto.ts`
- Create: `src/domains/v1/payment/payment.controller.spec.ts`
- Modify: `src/domains/v1/payment/payment.controller.ts`
- Modify: `src/domains/v1/payment/digiseller-payment-audit.service.ts`

**Interfaces:**
- Consumes: repository safe list/reveal selection and `importHistorical`.
- Produces: `GET /v1/payment/admin/digiseller-audits`, `GET /v1/payment/admin/digiseller-audits/:id/code`, and `POST /v1/payment/admin/digiseller-audits/import`.

- [ ] **Step 1: Write failing controller tests**

Assert `401` without JWT, `403` for a valid non-admin on every route, safe pagination/filter parsing, list response without encrypted fields, reveal response with `Cache-Control: no-store, private`, `Pragma: no-cache`, and `Vary: Authorization`, generic corrupt-record errors, and import with no payment call.

- [ ] **Step 2: Run the controller spec and confirm failure**

Run: `npm test -- --runInBand src/domains/v1/payment/payment.controller.spec.ts`

- [ ] **Step 3: Implement DTO validation and routes**

Use the existing JWT guard plus explicit `UserType.ADMIN` check. Keep the plaintext response body limited to `{ code }`; do not log or cache it.

- [ ] **Step 4: Run all payment-domain unit tests**

Run: `npm test -- --runInBand src/domains/v1/payment`

Expected: all pass.

- [ ] **Step 5: Commit**

Commit message: `feat(payment): expose protected digiseller audit admin API`.

### Task 7: Add the Digiseller audit tab to the admin repository

**Files:**
- Create: `src/lib/api/digiseller-audits.ts`
- Create: `src/components/logs/digiseller-audit-state.ts`
- Create: `src/components/logs/digiseller-audit-state.test.mts`
- Create: `src/components/logs/digiseller-audit-table.tsx`
- Modify: `src/app/admin/logs-general/page.tsx`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 6 endpoints and DTO fields.
- Produces: typed list/reveal/import API calls and an admin `Digiseller callbacks` tab with filters, pagination, masked list, temporary reveal/copy, and non-crediting import copy.

- [ ] **Step 1: Create an isolated admin worktree from deployed commit `9832a09`**

Create branch `yayzo/digiseller-payment-audit-admin`, fetch `origin/main`, and verify `origin/main` is already an ancestor. Do not modify the existing clean checkout.

- [ ] **Step 2: Write failing state/helper tests**

Assert API parameter serialization, masked display, reveal replacement when another row is selected, timeout expiry at 30 seconds, tab-change clearing, and absence of plaintext from list fixtures/query keys.

- [ ] **Step 3: Run the admin test and confirm failure**

Run: `npm test` after adding the new `.test.mts` path to the test script.

- [ ] **Step 4: Implement the typed API client**

Use the existing authenticated `apiClient`; use React Query only for masked lists. Implement reveal as an imperative no-cache request and keep plaintext only in local component state.

- [ ] **Step 5: Implement the table and integrate the third tab**

Clear plaintext after 30 seconds, on unmount/tab change, and before showing another row. Copy only after an explicit click. The import dialog states that it verifies/records only and does not credit balance.

- [ ] **Step 6: Run admin tests and production build**

Run: `npm test` and `npm run build`. Expected: both pass.

- [ ] **Step 7: Commit**

Commit message: `feat: add digiseller payment audit admin view`.

### Task 8: Whole-branch verification, review, deployment, and `main` alignment

**Files:**
- Verify all files changed by Tasks 1-7.
- No destructive schema rollback file is created.

**Interfaces:**
- Consumes: tested backend/admin commits and current production configuration.
- Produces: deployed backend/admin, live authorization and health evidence, clean pushed branches, and fast-forwarded `main` branches when remote refs remain unchanged.

- [ ] **Step 1: Run backend verification**

Run `npm run build`, all unit suites while explicitly excluding `src/domains/v1/order/order.admin-log.integration.spec.ts`, and `git diff --check`. Run the dangerous admin-log integration suite only if a separate disposable `ADMIN_LOG_TEST_DATABASE_URL` is available. Confirm `dist/src/data/geo.json` contains 228 countries.

- [ ] **Step 2: Run admin verification**

Run `npm test`, `npm run build`, and `git diff --check` in the admin worktree.

- [ ] **Step 3: Review the complete diffs and security invariants**

Search changed files for real emails/invoices, plaintext code fixtures, raw provider logging, secret names with assigned values, response spreading, and any import path that calls `successfulPayment`. Confirm both worktrees are clean after commits.

- [ ] **Step 4: Push feature branches and re-check remote ancestry**

Push `yayzo/digiseller-payment-audit` and `yayzo/digiseller-payment-audit-admin`. Fetch again; abort main updates if either remote `main` moved or is not an ancestor of the tested feature head.

- [ ] **Step 5: Prepare the production backend safely**

Back up the Timeweb database through the existing protected operations path, create `DIGISELLER_AUDIT_ENCRYPTION_KEY` in the VPS environment without printing it, build a commit-tagged backend image, and run `prisma migrate deploy` using the existing environment. Preserve the current container/image for rollback and never start a second live backend instance.

- [ ] **Step 6: Deploy and verify the backend**

Replace the container once, verify health/public APIs, confirm unauthenticated admin endpoints return `401`, authenticated non-admin endpoints return `403`, and inspect sanitized logs. Do not create a provider order, replay a callback, import an unknown code, or alter a balance.

- [ ] **Step 7: Deploy and verify the admin app**

Build a versioned admin release, switch PM2 to it, verify login/general logs/the new empty-or-masked audit tab, and confirm reveal is not requested until clicked. Preserve the previous release for rollback.

- [ ] **Step 8: Fast-forward both remote `main` branches**

Only after live verification, push each tested head to `main` as a fast-forward. If branch protection rejects direct updates, create PRs from the already pushed feature branches instead. Never force-push.

- [ ] **Step 9: Final production and cleanliness check**

Confirm the VPS image tag contains the deployed backend commit, PM2 points at the new admin release, both remote `main` refs equal the deployed commits, feature worktrees show no changes, and rollback artifacts remain available.

