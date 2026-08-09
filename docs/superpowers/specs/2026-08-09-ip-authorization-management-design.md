# IP Authorization Management Design

## Goal

Allow an authenticated customer to view and remove IP authorizations for a proxy order from the existing "IP Authorization" modal. Preserve the current add-IP workflow and username/password proxy access.

## Scope

- Extend the existing customer-facing IP authorization modal in `f.proxy.luxe`.
- Add authenticated backend operations to list and delete IP authorizations.
- Use Proxy-Seller API v1 `GET /auth/list` and `DELETE /auth/delete`.
- Verify the customer owns the provider order before returning or deleting an authorization.
- Deploy backend and frontend, then exercise the complete workflow in Chrome.

## Non-Goals

- No bulk "delete all" action.
- No management of username/password authorizations.
- No database schema changes.
- No changes to resident proxy whitelist management.
- No unrelated redesign of the proxy table or modal system.

## Backend Design

### Provider Integration

Add ProductService methods that:

1. Retrieve the canonical Proxy-Seller authorization collection from `GET /auth/list`.
2. Return only active or inactive IP authorization records; never return provider login or password fields.
3. Delete one authorization by exact provider authorization ID through `DELETE /auth/delete`.
4. Treat Proxy-Seller business responses with `status !== "success"` as application errors.

### Ownership Enforcement

UserService will perform authorization ownership checks before exposing or mutating provider data:

1. Load the authenticated user's paid order using the application's internal order ID or stored `proxySellerId`.
2. Require a non-null provider order ID.
3. Compare the base provider order number from each authorization's `orderNumber` with the order's `proxySellerId`.
4. For deletion, load the authorization from the provider collection first, verify that it is an IP authorization for the owned order, and only then call the provider delete endpoint.

An arbitrary order number or authorization ID supplied by a client must not be sufficient to access another customer's authorization.

### API Contract

- `GET /api/v1/user/orders/:orderId/ip-authorizations`
  - Guard: JWT.
  - Returns `{ items: [{ id, ip, active, orderNumber }] }`.
- `DELETE /api/v1/user/orders/:orderId/ip-authorizations/:authorizationId`
  - Guard: JWT.
  - Returns `{ success: true }` after confirmed provider deletion.

Expected errors:

- `404` when the application order is missing or is not owned by the authenticated user, avoiding order-existence disclosure.
- `404` when the authorization does not exist in that owned order.
- `400` for an order without a provider ID or for a non-IP authorization.
- `502` when Proxy-Seller rejects or cannot complete the operation.

## Frontend Design

Keep the existing key-icon action and popup layout. The modal will contain:

1. The existing add-IP form.
2. A divider and a compact list of current IP authorizations for the selected order.
3. One trash icon button per IP, with a tooltip and an inline confirmation state.
4. Loading, empty, deleting, success, and error states that do not resize the modal unpredictably.

After adding or deleting an IP, invalidate the authorization query and update the list without a page reload. Buttons remain disabled while their request is pending. English and Russian translations cover list labels, confirmation text, success messages, and provider errors.

## Testing

### Backend

- Listing returns only IP authorization metadata and no credentials.
- Listing rejects an order owned by another user.
- Deletion rejects an authorization tied to another user's order.
- Deletion rejects login/password authorizations.
- Successful deletion calls Proxy-Seller with the exact authorization ID.
- Provider business errors are propagated as a controlled gateway error.

### Frontend

- Modal loads and renders existing IP authorizations.
- Empty state appears when none exist.
- Delete requires confirmation.
- Confirmed deletion calls the correct endpoint and removes the row after refetch.
- Provider/API errors remain visible and allow retry.
- Existing add-IP flow still works and refreshes the list.

### Chrome E2E

Using the authenticated Chrome session:

1. Open the user's proxy list and the key-icon modal for a controlled test order.
2. Add a temporary IP authorization.
3. Confirm the IP appears in the modal list and in Proxy-Seller's canonical authorization list.
4. Delete that exact authorization through the new UI.
5. Confirm the row disappears, the canonical provider list has no test authorization, and the proxy remains accessible by username/password metadata.

Temporary authorization IDs and IPs must be recorded before mutation and cleaned up exactly even if the UI test fails midway.

## Deployment And Rollback

- Build backend from the exact current production image/source baseline so newer production-only changes are preserved.
- Build frontend from the latest repository commit plus this focused feature.
- Keep previous backend container/image and frontend release as rollback targets.
- Verify internal and external health, database connectivity, container restart counts, and browser behavior before completion.
