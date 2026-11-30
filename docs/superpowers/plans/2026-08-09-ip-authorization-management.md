# IP Authorization Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let authenticated customers list and remove individual Proxy-Seller IP authorizations from the existing proxy authorization modal without affecting username/password access.

**Architecture:** The Nest backend owns provider access and order-ownership checks. It exposes sanitized list and delete operations keyed by the application's internal order ID. The Next.js frontend extends the existing IP authorization modal with React Query-backed list and delete controls, while preserving the existing add form.

**Tech Stack:** NestJS, Prisma, Axios, Jest, Next.js 15, React 19, TanStack Query, Zustand, Vitest, Testing Library, Chrome browser automation, Docker.

## Global Constraints

- Use Proxy-Seller API v1 `GET /auth/list` and `DELETE /auth/delete`.
- Never return provider login or password fields from the new API.
- Verify application order ownership before listing or deleting authorizations.
- Delete only one exact IP authorization at a time; do not add bulk deletion.
- Do not change the database schema or resident proxy whitelist behavior.
- Preserve the existing add-IP workflow and current visual layout.
- Build production backend from the exact running image/source baseline.
- Keep exact rollback targets and an external QA cleanup manifest.

---

## File Map

### Backend repository: `a.proxy.luxe`

- Create `src/domains/product/rdo/ip-authorization.rdo.ts`: sanitized provider authorization types.
- Create `src/domains/product/product.authorization.spec.ts`: provider list/delete contract tests.
- Modify `src/domains/product/product.service.ts`: Proxy-Seller list/delete methods.
- Create `src/domains/v1/user/user.ip-authorization.spec.ts`: ownership and deletion behavior tests.
- Modify `src/domains/v1/user/user.service.ts`: owned-order lookup and authorization orchestration.
- Modify `src/domains/v1/user/user.controller.ts`: JWT-protected GET and DELETE routes.

### Frontend repository: `f.proxy.luxe`

- Modify `package.json` and lockfile: add Vitest and Testing Library commands/dependencies.
- Create `vitest.config.ts` and `vitest.setup.ts`: jsdom test environment and `@` alias.
- Modify `shared/interfaces/ip-authorization.interface.ts`: list/delete models.
- Create `entities/auth/api/ip-authorization.api.ts`: list/delete HTTP client.
- Create `entities/auth/api/ip-authorization.api.spec.ts`: data-layer tests.
- Create `entities/auth/hooks/queries/use-ip-authorizations.query.ts`: order-scoped query.
- Create `entities/auth/hooks/mutations/use-delete-ip-authorization.mutation.ts`: deletion and invalidation.
- Modify `entities/auth/hooks/mutations/use-ip-auth.mutation.ts`: invalidate the selected order after adding an IP.
- Create `features/auth/ip-authorization-list.tsx`: compact list, confirmation, errors, and empty state.
- Create `features/auth/ip-authorization-list.spec.tsx`: interaction tests.
- Modify `features/auth/id-auth.tsx`: compose add form and list using popup order IDs.
- Modify `entities/proxy/ui/proxy-list/proxy-list.tsx`: pass internal `orderId` into the popup.
- Modify `messages/ru/proxy-list.json` and `messages/en/proxy-list.json`: list/delete copy.

---

### Task 1: Backend Provider Authorization Client

**Files:**
- Create: `src/domains/product/rdo/ip-authorization.rdo.ts`
- Create: `src/domains/product/product.authorization.spec.ts`
- Modify: `src/domains/product/product.service.ts`

**Interfaces:**
- Produces: `IpAuthorizationRdo`, `ProductService.getIpAuthorizations(providerOrderId)`, and `ProductService.deleteIpAuthorization(authorizationId)`.
- Consumes: existing `ProductService.proxySeller` Axios client.

- [ ] **Step 1: Define the expected sanitized type in the failing test**

Create `product.authorization.spec.ts` with a ProductService instance whose `proxySeller` is replaced by a test double. Cover a mixed provider response containing one IP authorization and one login/password authorization:

```ts
it('returns only sanitized IP authorizations for the requested provider order', async () => {
  proxySeller.get.mockResolvedValue({
    data: {
      status: 'success',
      data: [
        {
          id: 'ip-auth-1',
          active: true,
          ip: '203.0.113.10',
          orderNumber: '5094738_108303894',
        },
        {
          id: 'password-auth-1',
          active: true,
          login: 'secret-login',
          password: 'secret-password',
          orderNumber: '5094738_108303894',
        },
        {
          id: 'other-order-ip',
          active: true,
          ip: '203.0.113.20',
          orderNumber: '9999999_100',
        },
      ],
      errors: [],
    },
  });

  await expect(service.getIpAuthorizations('5094738')).resolves.toEqual([
    {
      id: 'ip-auth-1',
      active: true,
      ip: '203.0.113.10',
      orderNumber: '5094738_108303894',
    },
  ]);
});
```

Add tests that expect `deleteIpAuthorization('ip-auth-1')` to call:

```ts
expect(proxySeller.delete).toHaveBeenCalledWith('/auth/delete', {
  data: { id: 'ip-auth-1' },
});
```

Add provider error tests expecting `HttpException` status `502` when `status !== 'success'` for list or delete.

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
yarn test --runInBand src/domains/product/product.authorization.spec.ts
```

Expected: FAIL because `getIpAuthorizations` and `deleteIpAuthorization` do not exist.

- [ ] **Step 3: Add the sanitized type**

Create `ip-authorization.rdo.ts`:

```ts
export interface IpAuthorizationRdo {
  id: string;
  active: boolean;
  ip: string;
  orderNumber: string;
}
```

- [ ] **Step 4: Implement minimal provider methods**

Add to ProductService:

```ts
async getIpAuthorizations(
  providerOrderId: string,
): Promise<IpAuthorizationRdo[]> {
  const response = await this.proxySeller.get('/auth/list');
  if (response.data?.status !== 'success') {
    throw new HttpException('Unable to load IP authorizations', 502);
  }

  const items = Array.isArray(response.data.data) ? response.data.data : [];
  return items
    .filter(
      (item: any) =>
        typeof item.ip === 'string' &&
        item.ip.length > 0 &&
        String(item.orderNumber || '').split('_')[0] === providerOrderId,
    )
    .map((item: any) => ({
      id: String(item.id),
      active: Boolean(item.active),
      ip: item.ip,
      orderNumber: String(item.orderNumber),
    }));
}

async deleteIpAuthorization(authorizationId: string): Promise<void> {
  const response = await this.proxySeller.delete('/auth/delete', {
    data: { id: authorizationId },
  });
  if (
    response.data?.status !== 'success' ||
    response.data?.data?.deleted !== true
  ) {
    throw new HttpException('Unable to delete IP authorization', 502);
  }
}
```

- [ ] **Step 5: Verify GREEN and build**

Run:

```bash
yarn test --runInBand src/domains/product/product.authorization.spec.ts
yarn build
```

Expected: provider tests PASS and Nest build exits `0`.

- [ ] **Step 6: Commit the provider client**

```bash
git add src/domains/product/rdo/ip-authorization.rdo.ts \
  src/domains/product/product.authorization.spec.ts \
  src/domains/product/product.service.ts
git commit -m "feat: add Proxy-Seller IP authorization client"
```

---

### Task 2: Backend Owned-Order API

**Files:**
- Create: `src/domains/v1/user/user.ip-authorization.spec.ts`
- Modify: `src/domains/v1/user/user.service.ts`
- Modify: `src/domains/v1/user/user.controller.ts`

**Interfaces:**
- Consumes: `ProductService.getIpAuthorizations(providerOrderId)` and `deleteIpAuthorization(authorizationId)` from Task 1.
- Produces: `UserService.getIpAuthorizations(userId, orderId)`, `UserService.deleteIpAuthorization(userId, orderId, authorizationId)`, and two HTTP routes.

- [ ] **Step 1: Write ownership-focused failing tests**

Create `user.ip-authorization.spec.ts` with Prisma and ProductService test doubles. Required assertions:

Import `PaymentStatus` from `@prisma/client` in the test; `UserService` already imports this enum.

```ts
it('lists authorizations only after finding an order owned by the user', async () => {
  prisma.order.findFirst.mockResolvedValue({
    id: 'app-order-1',
    userId: 'user-1',
    proxySellerId: '5094738',
    status: PaymentStatus.PAID,
  });
  productService.getIpAuthorizations.mockResolvedValue([
    {
      id: 'ip-auth-1',
      active: true,
      ip: '203.0.113.10',
      orderNumber: '5094738_108303894',
    },
  ]);

  await expect(
    service.getIpAuthorizations('user-1', 'app-order-1'),
  ).resolves.toEqual({ items: expect.any(Array) });
  expect(prisma.order.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        id: 'app-order-1',
        userId: 'user-1',
        status: PaymentStatus.PAID,
      },
    }),
  );
});
```

Add tests for:

- missing/not-owned order returns `404` without calling ProductService;
- order with `proxySellerId: null` returns `400`;
- delete returns `404` when authorization ID is absent from the owned order's filtered IP list;
- successful delete calls `deleteIpAuthorization` with the exact ID;
- a login/password authorization cannot appear in the filtered list and therefore cannot be deleted.

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
yarn test --runInBand src/domains/v1/user/user.ip-authorization.spec.ts
```

Expected: FAIL because the service methods do not exist.

- [ ] **Step 3: Implement owned-order lookup and orchestration**

Add a private helper and public methods to UserService:

```ts
private async getOwnedProviderOrder(userId: string, orderId: string) {
  const order = await this.prisma.order.findFirst({
    where: { id: orderId, userId, status: PaymentStatus.PAID },
    select: { id: true, proxySellerId: true },
  });
  if (!order) {
    throw new HttpException('Order not found', 404);
  }
  if (!order.proxySellerId) {
    throw new HttpException('Order has no provider identifier', 400);
  }
  return order;
}

async getIpAuthorizations(userId: string, orderId: string) {
  const order = await this.getOwnedProviderOrder(userId, orderId);
  const items = await this.productService.getIpAuthorizations(
    order.proxySellerId,
  );
  return { items };
}

async deleteIpAuthorization(
  userId: string,
  orderId: string,
  authorizationId: string,
) {
  const order = await this.getOwnedProviderOrder(userId, orderId);
  const items = await this.productService.getIpAuthorizations(
    order.proxySellerId,
  );
  if (!items.some((item) => item.id === authorizationId)) {
    throw new HttpException('IP authorization not found', 404);
  }
  await this.productService.deleteIpAuthorization(authorizationId);
  return { success: true };
}
```

- [ ] **Step 4: Add JWT-protected routes**

Add to UserController:

```ts
@Get('orders/:orderId/ip-authorizations')
@UseGuards(AuthGuard('jwt'))
async getIpAuthorizations(
  @Param('orderId') orderId: string,
  @Request() request,
) {
  return this.userService.getIpAuthorizations(request.user.id, orderId);
}

@Delete('orders/:orderId/ip-authorizations/:authorizationId')
@UseGuards(AuthGuard('jwt'))
async deleteIpAuthorization(
  @Param('orderId') orderId: string,
  @Param('authorizationId') authorizationId: string,
  @Request() request,
) {
  return this.userService.deleteIpAuthorization(
    request.user.id,
    orderId,
    authorizationId,
  );
}
```

- [ ] **Step 5: Verify backend tests and build**

Run:

```bash
yarn test --runInBand \
  src/domains/product/product.authorization.spec.ts \
  src/domains/v1/user/user.ip-authorization.spec.ts
yarn build
```

Expected: both suites PASS and build exits `0`.

- [ ] **Step 6: Commit the owned API**

```bash
git add src/domains/v1/user/user.ip-authorization.spec.ts \
  src/domains/v1/user/user.service.ts \
  src/domains/v1/user/user.controller.ts
git commit -m "feat: expose owned IP authorization management"
```

---

### Task 3: Frontend Test Harness And Data Layer

**Files:**
- Modify: `package.json`
- Modify: lockfile
- Create: `vitest.config.ts`
- Create: `vitest.setup.ts`
- Modify: `shared/interfaces/ip-authorization.interface.ts`
- Create: `entities/auth/api/ip-authorization.api.ts`
- Create: `entities/auth/api/ip-authorization.api.spec.ts`
- Create: `entities/auth/hooks/queries/use-ip-authorizations.query.ts`
- Create: `entities/auth/hooks/mutations/use-delete-ip-authorization.mutation.ts`
- Modify: `entities/auth/hooks/mutations/use-ip-auth.mutation.ts`

**Interfaces:**
- Produces: `IpAuthorization`, `ipAuthorizations.list`, `ipAuthorizations.delete`, `useIpAuthorizations`, and `useDeleteIpAuthorization`.
- Consumes: backend routes from Task 2 and existing `apiClient`/React Query provider.

- [ ] **Step 1: Create the frontend worktree**

From `f.proxy.luxe`:

```bash
git worktree add /tmp/f-proxy-luxe-ip-auth-management \
  -b yayzo/ip-auth-management
cd /tmp/f-proxy-luxe-ip-auth-management
yarn install --frozen-lockfile
```

Verify `git status --short` is clean before changes.

- [ ] **Step 2: Add the minimal test runner**

Install:

```bash
yarn add --dev vitest jsdom @testing-library/react \
  @testing-library/jest-dom @testing-library/user-event
```

Add `"test": "vitest run"` to scripts. Configure `vitest.config.ts`:

```ts
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, '.') } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    restoreMocks: true,
  },
});
```

`vitest.setup.ts` imports `@testing-library/jest-dom/vitest`.

- [ ] **Step 3: Write failing API client tests**

Mock only `apiClient` and assert the real API module builds the correct paths:

```ts
it('loads authorizations for an application order', async () => {
  vi.mocked(apiClient.get).mockResolvedValue({
    data: { items: [{ id: 'auth-1', ip: '203.0.113.10', active: true }] },
  } as never);

  await expect(ipAuthorizations.list('app-order-1')).resolves.toEqual({
    items: [{ id: 'auth-1', ip: '203.0.113.10', active: true }],
  });
  expect(apiClient.get).toHaveBeenCalledWith(
    '/api/v1/user/orders/app-order-1/ip-authorizations',
  );
});

it('deletes one exact authorization', async () => {
  vi.mocked(apiClient.delete).mockResolvedValue({
    data: { success: true },
  } as never);

  await ipAuthorizations.delete('app-order-1', 'auth-1');
  expect(apiClient.delete).toHaveBeenCalledWith(
    '/api/v1/user/orders/app-order-1/ip-authorizations/auth-1',
  );
});
```

- [ ] **Step 4: Run the data-layer test and verify RED**

Run:

```bash
yarn test entities/auth/api/ip-authorization.api.spec.ts
```

Expected: FAIL because the API module does not exist.

- [ ] **Step 5: Implement types, API, and hooks**

Extend the interface file:

```ts
export interface IpAuthorization {
  id: string;
  ip: string;
  active: boolean;
  orderNumber: string;
}

export interface IpAuthorizationListResponse {
  items: IpAuthorization[];
}
```

Implement the API module with URL-encoded path segments and Axios error messages. Implement:

```ts
useQuery({
  queryKey: ['ip-authorizations', orderId],
  queryFn: () => ipAuthorizations.list(orderId),
  enabled: Boolean(orderId),
});
```

The delete mutation accepts `{ orderId, authorizationId }` and invalidates `['ip-authorizations', orderId]` on success. Change `useIpAuth` to accept an optional `orderId` and invalidate the same key after successful add.

- [ ] **Step 6: Verify frontend data tests and build**

Run:

```bash
yarn test entities/auth/api/ip-authorization.api.spec.ts
yarn build
```

Expected: API tests PASS and Next build exits `0`.

- [ ] **Step 7: Commit frontend data infrastructure**

```bash
git add package.json yarn.lock vitest.config.ts vitest.setup.ts \
  shared/interfaces/ip-authorization.interface.ts \
  entities/auth/api/ip-authorization.api.ts \
  entities/auth/api/ip-authorization.api.spec.ts \
  entities/auth/hooks/queries/use-ip-authorizations.query.ts \
  entities/auth/hooks/mutations/use-delete-ip-authorization.mutation.ts \
  entities/auth/hooks/mutations/use-ip-auth.mutation.ts
git commit -m "feat: add IP authorization data layer"
```

---

### Task 4: Frontend Authorization List UI

**Files:**
- Create: `features/auth/ip-authorization-list.tsx`
- Create: `features/auth/ip-authorization-list.spec.tsx`
- Modify: `features/auth/id-auth.tsx`
- Modify: `entities/proxy/ui/proxy-list/proxy-list.tsx`
- Modify: `messages/ru/proxy-list.json`
- Modify: `messages/en/proxy-list.json`

**Interfaces:**
- Consumes: `useIpAuthorizations(orderId)` and `useDeleteIpAuthorization()` from Task 3.
- Produces: `IpAuthorizationList({ orderId })` and a modal that receives both `orderId` and `order_number` popup parameters.

- [ ] **Step 1: Write failing interaction tests**

Mock the two hooks at their module boundaries and render `IpAuthorizationList`. Cover:

```tsx
it('requires confirmation before deleting an IP authorization', async () => {
  mockUseIpAuthorizations.mockReturnValue({
    data: {
      items: [
        {
          id: 'auth-1',
          ip: '203.0.113.10',
          active: true,
          orderNumber: '5094738_108303894',
        },
      ],
    },
    isLoading: false,
    error: null,
  });

  render(<IpAuthorizationList orderId="app-order-1" />);
  await user.click(screen.getByRole('button', { name: /remove 203.0.113.10/i }));
  expect(deleteMutation.mutate).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: /confirm removal/i }));
  expect(deleteMutation.mutate).toHaveBeenCalledWith({
    orderId: 'app-order-1',
    authorizationId: 'auth-1',
  });
});
```

Also cover loading, empty list, API error, and cancellation of confirmation.

- [ ] **Step 2: Run the component test and verify RED**

Run:

```bash
yarn test features/auth/ip-authorization-list.spec.tsx
```

Expected: FAIL because `IpAuthorizationList` does not exist.

- [ ] **Step 3: Implement the compact list component**

Use Lucide `Trash2`, `Check`, `X`, and `Loader2` icons. Keep a single `confirmingId` state. Each row has a stable minimum height and displays the IP plus active state. The initial trash button has an accessible name containing the IP; confirmation buttons use translated accessible names and tooltips.

Do not nest a new card inside the modal card. Use an unframed divider/list consistent with the current black/gold form styling.

- [ ] **Step 4: Wire modal parameters and add-query refresh**

In the proxy table popup call, pass both identifiers:

```ts
openPopup('ip-auth-enter', {
  orderId: proxy.orderId || '',
  order_number: proxy.order_number || '',
});
```

In `id-auth.tsx`, read both values. Pass `orderId` to `useIpAuth(orderId)` so successful add invalidates the list, and render `<IpAuthorizationList orderId={orderId} />` below the existing form only when `orderId` is present.

- [ ] **Step 5: Add Russian and English copy**

Add exact keys under `proxyList.ipAuth`:

```json
{
  "currentAuthorizations": "Текущие IP",
  "emptyAuthorizations": "IP-авторизации не добавлены",
  "loadError": "Не удалось загрузить IP-авторизации",
  "remove": "Удалить {ip}",
  "confirmRemove": "Подтвердить удаление",
  "cancelRemove": "Отменить",
  "removeSuccess": "IP-авторизация отключена",
  "removeError": "Не удалось отключить IP-авторизацию"
}
```

Add matching natural English translations.

- [ ] **Step 6: Verify UI tests, lint, and production build**

Run:

```bash
yarn test
yarn lint
yarn build
```

Expected: all tests PASS, lint exits `0`, and Next build exits `0`.

- [ ] **Step 7: Commit the UI**

```bash
git add features/auth/ip-authorization-list.tsx \
  features/auth/ip-authorization-list.spec.tsx \
  features/auth/id-auth.tsx \
  entities/proxy/ui/proxy-list/proxy-list.tsx \
  messages/ru/proxy-list.json messages/en/proxy-list.json
git commit -m "feat: manage IP authorizations in proxy modal"
```

---

### Task 5: Integrated Verification And Production Deployment

**Files:**
- No application files beyond Tasks 1-4.
- Temporary deployment manifests must live outside replaceable containers and be removed after exact cleanup.

**Interfaces:**
- Consumes: completed backend and frontend branches.
- Produces: deployed backend/frontend with retained rollback targets.

- [ ] **Step 1: Run final local verification**

Backend:

```bash
yarn test --runInBand \
  src/domains/product/product.authorization.spec.ts \
  src/domains/v1/user/user.ip-authorization.spec.ts
yarn build
git diff --check
```

Frontend:

```bash
yarn test
yarn lint
yarn build
git diff --check
```

Record suite/test counts and exit codes.

- [ ] **Step 2: Prepare the backend production derivative image**

On the VPS, record the running container ID, image ID, environment names, ports, volumes, restart policy, and health response. Copy the exact running image's source to an isolated build context. Apply only the feature files/hunks from the backend branch, then build a derivative image whose Dockerfile runs the two focused Jest suites and `yarn build`.

Do not build from `/var/www/a.proxy.luxe` unless a full recursive diff proves it matches the running image.

- [ ] **Step 3: Replace backend with rollback retained**

Tag the old image, save `docker inspect`, stop and rename the old container, and start the new image with the exact prior environment file, port, volume, and restart policy. Verify:

```text
GET http://127.0.0.1:6001/api/v1/healthz
GET https://api.proxy.luxe/api/v1/healthz
```

Expected: `status: ok`, `database: connected`, new container `restart_count: 0`.

- [ ] **Step 4: Discover and preserve the frontend deployment target**

Identify the currently serving frontend process/container and release path before mutation. Record the current commit/build artifact and create an exact rollback copy. Deploy the frontend branch using the existing production mechanism, then verify the domain serves the new hashed assets without console/runtime errors.

- [ ] **Step 5: Run Chrome E2E with an exact cleanup manifest**

Use the explicitly requested Chrome browser and its existing authenticated session. Before mutation, write a host-side manifest containing the test account email, internal order ID, provider order number, temporary IP, and any returned authorization ID.

Flow:

1. Open the proxy list and choose a non-resident controlled order.
2. Open the key-icon "IP Authorization" modal.
3. Add one temporary operator-controlled public IP.
4. Confirm the new row appears without reloading.
5. Query Proxy-Seller `GET /auth/list` from the VPS and record the exact new ID.
6. Click the row trash icon, confirm deletion, and observe the row disappear.
7. Query `GET /auth/list` again and assert the exact ID is absent.
8. Query `/proxy/list/{type}` and assert proxy count and username/password metadata remain present.
9. Capture desktop and mobile-width screenshots and check there is no clipped or overlapping modal content.

If Chrome authentication is missing, stop and ask the user to sign in in Chrome; do not switch browser families.

- [ ] **Step 6: Cleanup and post-deploy checks**

Delete any residual test authorization by exact ID if the UI flow failed after creation. Prove zero test authorization residue, then remove the protected QA manifest. Recheck backend/frontend health, container restart count, browser console/network failures, and `git status` in both worktrees.

- [ ] **Step 7: Keep rollback and report release identifiers**

Retain the immediate previous backend container/image and frontend release. Report backend image tag, frontend commit, test counts, E2E evidence, and any residual risk. Do not remove unrelated user changes from the original checkouts.
