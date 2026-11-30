# Digiseller payment-code audit

Status: proposed  
Date: 2026-10-18  
Audience: backend, admin-panel, and operations maintainers

## Problem

The Digiseller success callback currently receives a payment `uniquecode`, verifies it with Digiseller, and credits the user through the normal payment flow. The code is not retained in a structured audit record. If verification fails, the callback may leave no `Payment` row, which prevents an administrator from distinguishing an unverified callback from a payment that never reached the application. The callback also writes the raw code to ordinary application logs, where sensitive values should not be stored.

Historical Digiseller order information can be read by invoice number, but the official order-info response does not include the original unique code. Exact historical codes therefore cannot be reconstructed from an invoice alone.

## Goals

- Capture every syntactically valid Digiseller unique code before calling the provider.
- Keep failed and successful callbacks visible to administrators without changing existing payment or balance semantics.
- Store full codes encrypted at rest and show only a masked value in list responses.
- Permit an administrator to reveal a full code through a separate explicit action.
- Preserve callback idempotency and guarantee that duplicate callbacks cannot credit a balance twice.
- Allow a known historical code to be imported and verified without crediting a balance.
- Remove full unique codes and provider credentials from ordinary logs.

## Non-goals

- Reconstructing a unique code from an invoice, email, or payment amount.
- Automatically crediting historical orders during import.
- Reprocessing failed payments from the admin UI.
- Changing Digiseller tariffs, provider API version, or the public payment-history contract.
- Exposing codes to customers or non-admin users.

## Security model

The Digiseller unique code is treated as a payment credential. It must not appear in public APIs, list endpoints, URLs, logs, error messages, analytics, or frontend persistence.

The backend receives one dedicated environment secret, `DIGISELLER_AUDIT_ENCRYPTION_KEY`, encoded as 32 random bytes in base64. Version 1 derives two independent subkeys from this master key with HKDF-SHA-256 and distinct context labels:

- `digiseller-audit-encryption-v1` for AES-256-GCM encryption;
- `digiseller-audit-fingerprint-v1` for HMAC-SHA-256 fingerprints.

Each record uses a cryptographically random 12-byte IV. The database stores ciphertext, IV, authentication tag, encryption version, a deterministic HMAC fingerprint, and the last four characters. It never stores the plaintext code. The HMAC fingerprint supports idempotent upserts without making low-entropy guesses verifiable from a raw hash.

Decryption is permitted only inside the ADMIN-only reveal handler. List serialization must use an explicit projection so encryption fields cannot leak through accidental object spreading.

## Data model

Add a Prisma enum and model equivalent to the following logical schema. Exact relation names may follow existing repository conventions.

```text
enum DigisellerPaymentAuditStatus {
  RECEIVED
  VERIFIED
  CREDITED
  FAILED
}

DigisellerPaymentAudit
  id                    UUID primary key
  codeCiphertext        text
  codeIv                text
  codeAuthTag           text
  codeFingerprint       text unique
  codeLast4             text
  encryptionVersion     integer default 1
  inv                   integer nullable, indexed
  userId                UUID nullable, indexed
  providerEmail         text nullable
  amount                decimal nullable
  status                DigisellerPaymentAuditStatus
  errorCode             text nullable
  receivedAt            timestamp
  verifiedAt            timestamp nullable
  creditedAt            timestamp nullable
  createdAt             timestamp
  updatedAt             timestamp
```

`userId` is nullable because a provider response may be malformed or refer to a missing local user. `inv` is indexed but not initially unique: the fingerprint is the source of callback idempotency, while preserving conflicting provider evidence is safer than overwriting it. `errorCode` contains only an application-owned, allow-listed classification such as `PROVIDER_REJECTED`, `USER_NOT_FOUND`, or `AMOUNT_INVALID`; it must not contain provider response bodies or secrets.

The migration is additive. Existing `Payment` rows and the unique constraint on `(inv, method)` remain unchanged.

## Callback flow

The public success callback keeps its current external response contract.

1. Normalize and validate `uniquecode` as exactly 16 uppercase hexadecimal characters. Reject invalid input without storing it.
2. Derive the HMAC fingerprint and encrypt the code.
3. Upsert the audit row by fingerprint as `RECEIVED`. This write must succeed before any provider request or balance mutation. A storage failure stops processing so a later callback retry remains safe and auditable.
4. Authenticate to Digiseller and request the purchase by unique code.
5. Validate the provider response, invoice, user option, amount, and local user. On success, update the audit row to `VERIFIED` with the non-secret metadata.
6. Call the existing idempotent `successfulPayment` path. Its `(inv, method)` uniqueness remains the financial double-credit guard.
7. Mark the audit row `CREDITED` only after the existing payment path either creates the payment or confirms the same payment was already processed.
8. On a controlled failure, update the row to `FAILED` with a sanitized `errorCode`. Return the existing callback failure response without including provider details.

A retry of the same code reuses the same audit record. Status transitions are monotonic except that a retry may move `FAILED` to `VERIFIED` and then `CREDITED`. A `CREDITED` record is terminal and must never invoke the provider or payment service again.

Application logs use audit ID, invoice when known, status, and sanitized error code. The current raw-code log statement is removed.

## Admin API

All routes require the existing JWT authentication and explicit `ADMIN` authorization used by the current admin controllers.

### List audits

`GET /v1/payment/admin/digiseller-audits`

Supports pagination and filters for invoice, email, status, and date. Each result contains only:

- audit ID;
- invoice;
- local user ID and display email when available;
- verified provider email when available;
- amount;
- status and sanitized error code;
- masked code in the form `••••••••••••ABCD`;
- received, verified, credited, and updated timestamps.

Ciphertext, IV, authentication tag, fingerprint, and full code are never selected or serialized.

### Reveal a code

`GET /v1/payment/admin/digiseller-audits/:id/code`

This endpoint performs a fresh ADMIN check, selects the encrypted fields explicitly, decrypts the value, and returns `{ code }`. It sets `Cache-Control: no-store, private`, `Pragma: no-cache`, and `Vary: Authorization`. It returns a generic error for missing, corrupt, or unsupported-version records. Request logs may contain the audit ID but never the response body.

### Import a known historical code

`POST /v1/payment/admin/digiseller-audits/import`

The body contains only `{ uniqueCode }`. The service validates and stores the code, performs a read-only Digiseller verification, and records verified metadata. It never calls `successfulPayment`, creates a `Payment`, or changes a balance. The response returns the same masked DTO as the list endpoint.

Importing the same code is idempotent. A historical order may be credited only through a separate, explicitly designed and approved financial workflow; that action is outside this change.

## Admin UI

Add a `Digiseller callbacks` section under the payment/general-log area rather than merging audit rows into the existing `Payment` table. This keeps failed callbacks visible even when no payment exists and prevents ambiguous financial totals.

The table shows invoice, email, amount, status, masked code, error classification, and timestamps. It supports the backend filters and pagination. The full code is absent from list data and page markup.

An administrator can press `Reveal` for one row. The UI fetches the reveal endpoint on demand, displays the value temporarily, allows an explicit copy action, and clears it after 30 seconds, on navigation, or when another row is selected. The response is not written to local storage, session storage, URL state, telemetry, or a long-lived query cache.

An `Import code` form accepts a known historical code and clearly states that import only verifies and records the order; it does not credit a user or modify a balance.

## Historical orders

Invoice-only provider lookups cannot supply the original unique code. For already identified historical paid invoices, an operator must first retrieve the code from the authenticated Digiseller merchant interface or receive it through an approved support channel. The administrator can then use the import action. Import must not trigger a callback, replay a purchase, or adjust funds.

No real customer email, invoice, code, user ID, credential, or server address is committed to source control or test fixtures.

## Error handling and observability

- Provider authentication, timeout, rejection, malformed response, missing user, invalid amount, and database failure have distinct internal error classes.
- Admin-visible `errorCode` values are allow-listed and contain no raw provider text.
- Metrics count callbacks and transitions by status/error class without code, email, or invoice labels.
- Logs correlate through audit ID; invoice may be logged after verification, but email and code must not be logged.
- Alerts should focus on elevated `FAILED` rates and provider authentication errors.
- The in-memory provider-read cache must never cache unique-code verification responses or decrypted codes.

## Tests

### Backend unit tests

- AES-GCM round trip succeeds; altered ciphertext, IV, and tag fail closed.
- Fingerprints are deterministic while ciphertext differs because of random IVs.
- Plaintext never appears in the persistence object or list DTO.
- Invalid code format is rejected before persistence or provider access.
- Audit persistence occurs before the provider request.
- Provider failure records `FAILED` with a sanitized code.
- Successful verification transitions through `VERIFIED` to `CREDITED`.
- Duplicate callbacks do not invoke balance credit twice.
- A terminal `CREDITED` retry performs no provider or payment call.
- Historical import verifies and stores metadata but never calls the payment service.

### Backend authorization and integration tests

- Unauthenticated requests receive `401`; authenticated non-admin users receive `403` for list, reveal, and import.
- List responses contain only the safe projection.
- Reveal is ADMIN-only and sends no-store headers.
- Corrupt ciphertext fails without leaking details.
- Database uniqueness preserves callback idempotency under concurrent requests.
- Balance and `Payment` counts remain unchanged after import.

Any database integration suite must use a separate disposable database through its dedicated test URL. It must never target the Timeweb production database.

### Admin tests

- List renders only a masked value.
- Reveal is requested only after a click and is cleared on timeout/navigation.
- Copy requires an explicit user action.
- Import messaging states that no credit occurs.
- API errors do not display provider bodies or retain a previously revealed code.

## Deployment and rollback

1. Generate and review an additive Prisma migration.
2. Create the encryption key in the production secret environment without printing or committing it.
3. Back up the production database and apply the migration.
4. Deploy the backend first, preserving the current image/container as rollback material and ensuring only one backend instance runs cron jobs.
5. Verify callback behavior with unit/integration tests and read-only production health checks. Do not create a real provider order for verification.
6. Deploy the admin UI and verify authorization, masked listing, reveal no-store headers, and read-only import semantics with a controlled non-financial test record.

Rollback deploys the prior admin build and backend image. The additive audit table remains in place so captured evidence is not destroyed; schema removal is a separate reviewed operation. If the encryption secret is unavailable, callback processing fails closed before crediting and operators restore the secret before retrying.

## Alternatives considered

### Store the code in `Payment`

Rejected because failed callbacks have no `Payment` row, and mixing a credential into a financial ledger broadens accidental exposure through existing history APIs.

### Store only the last four characters

Rejected because it cannot support the administrator's explicit recovery need and cannot prove whether two callbacks carried the same credential.

### Store plaintext in a protected table

Rejected because database snapshots, manual queries, and accidental serialization would expose reusable payment credentials.

### Use an in-memory map only

Rejected because codes and failure evidence would be lost on restart or deployment, and multiple instances would have inconsistent state. Memory caching remains appropriate only for short-lived, non-secret provider reference data.

## Decision

Use a dedicated encrypted audit model, HMAC-based idempotency, a safe list projection, an explicit ADMIN-only reveal endpoint, and a non-crediting historical import flow. This isolates sensitive payment evidence from the normal ledger while preserving the existing financial idempotency boundary.
