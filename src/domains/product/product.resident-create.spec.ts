import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { ProductController } from './product.controller';
import { ProductService } from './product.service';

describe('Resident list creation', () => {
  const input = {
    title: '452',
    ports: 880,
    rotation: -1,
    geo: { country: 'US' },
    whitelist: '',
    package_key: 'owned-package',
  };
  const active = {
    package_key: input.package_key,
    is_active: true,
    is_link_date: false,
    expired_at: { date: '2099-01-11 23:59:59.999000', timezone: 'UTC' },
    traffic_limit: '2147483648',
    traffic_left: '1610612736',
    rotation: -1,
  };
  const inactive = { ...active, is_active: false };
  const paid = {
    id: 'order-1',
    end_date: '11.01.2099',
    residentFulfillment: {
      stage: 'applied',
      fundsCaptured: true,
      packageKey: input.package_key,
      expiry: '11.01.2099',
      target: '2147483648',
    },
  };
  const ok = (data: unknown) => ({
    data: { status: 'success', data, errors: [] },
  });
  const rejection = (message: string) => ({
    data: { status: 'error', data: null, errors: [{ code: 0, message }] },
  });
  const created = ok({ id: 123, title: '452' });
  const packages = '/residentsubuser/packages';
  const update = '/residentsubuser/update';
  const add = 'residentsubuser/list/add';
  const api = { get: jest.fn(), post: jest.fn() };
  const findFirst = jest.fn();
  let app: INestApplication;
  let principal: string | undefined;
  const submit = () =>
    request(app.getHttpServer())
      .post('/v1/products/modify-proxy/resident')
      .send(input);

  beforeEach(async () => {
    principal = 'owner';
    findFirst.mockReset().mockImplementation(({ where }) => {
      if (where.status !== 'PAID') return null;
      return where.userId === 'owner' &&
        where.type === 'resident' &&
        where.proxySellerId === input.package_key
        ? paid
        : null;
    });
    api.get.mockReset().mockImplementation(async (path) => {
      if (path === packages) return ok([active]);
      if (path === '/resident/package')
        return ok({
          package_key: 'main',
          is_active: true,
          traffic_left: '5000000000',
          expired_at: '11.01.2099 23:59:59',
        });
      throw new Error('Unexpected provider read');
    });
    api.post.mockReset().mockImplementation(async (path) => {
      if (path === add) return created;
      if (path === update) return ok(active);
      throw new Error('Unexpected provider write');
    });
    const service = new ProductService(new ConfigService(), {
      order: { findFirst },
    } as any);
    (service as any).proxySeller = api;
    jest
      .spyOn(service, 'withResidentLock')
      .mockImplementation(async (_, action) => action());
    const module = await Test.createTestingModule({
      controllers: [ProductController],
      providers: [{ provide: ProductService, useValue: service }],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate(context: ExecutionContext) {
          if (!principal) return false;
          context.switchToHttp().getRequest().user = { id: principal };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('restores only the paid active flag and verifies it before creating the requested list', async () => {
    api.get.mockResolvedValueOnce(ok([inactive]));
    await submit().expect(201, { status: 'success' });
    expect(api.post.mock.calls.map(([path, body]) => [path, body])).toEqual([
      [update, { package_key: 'owned-package', is_active: true }],
      [
        add,
        {
          package_key: 'owned-package',
          export: { ports: 880 },
          rotation: -1,
          whitelist: '',
          geo: { country: 'US' },
          title: '452',
        },
      ],
    ]);
    expect(api.get.mock.calls.map(([path]) => path)).toEqual([
      packages,
      '/resident/package',
      packages,
    ]);
    expect(api.get.mock.invocationCallOrder[2]).toBeLessThan(
      api.post.mock.invocationCallOrder[1],
    );
  });

  it('rechecks stale active status on an explicit inactive rejection and retries only after recovery', async () => {
    api.get
      .mockResolvedValueOnce(ok([active]))
      .mockResolvedValueOnce(ok([inactive]));
    api.post.mockResolvedValueOnce(rejection('Package not active'));
    await submit().expect(201);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([
      add,
      update,
      add,
    ]);
  });

  it.each([undefined, 'other-user'])(
    'prevents writes by %s even for an active package',
    async (user) => {
      principal = user;
      await submit().expect(403);
      expect(api.get).not.toHaveBeenCalled();
      expect(api.post).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['empty', { traffic_left: '0' }],
    ['linked to main package', { is_link_date: true }],
    ['different limit', { traffic_limit: '9999999999' }],
    ['different expiry', { expired_at: { date: '2099-01-15 23:59:59' } }],
  ])('leaves an ineligible package alone (%s)', async (_, changes) => {
    api.get.mockResolvedValueOnce(ok([{ ...inactive, ...changes }]));
    await submit().expect(400);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('rejects an expired allocation even if the dates still match the paid order', async () => {
    findFirst.mockResolvedValueOnce({
      end_date: '11.01.2020',
      residentFulfillment: {
        ...paid.residentFulfillment,
        expiry: '11.01.2020',
      },
    });
    api.get.mockResolvedValueOnce(
      ok([{ ...inactive, expired_at: { date: '2020-01-11 23:59:59' } }]),
    );
    await submit().expect(400);
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([null, { ...paid.residentFulfillment, fundsCaptured: false }])(
    'requires a captured allocation (%p)',
    async (residentFulfillment) => {
      findFirst.mockResolvedValueOnce({ ...paid, residentFulfillment });
      api.get.mockResolvedValueOnce(ok([inactive]));
      await submit().expect(400);
      expect(api.post).not.toHaveBeenCalled();
    },
  );

  it('leaves the package alone while another checkout awaits reconciliation', async () => {
    findFirst
      .mockResolvedValueOnce(paid)
      .mockResolvedValueOnce({ id: 'pending' });
    api.get.mockResolvedValueOnce(ok([inactive]));
    await submit().expect(409);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('does not attempt activation if the parent package is inactive', async () => {
    api.get
      .mockResolvedValueOnce(ok([inactive]))
      .mockResolvedValueOnce(ok({ is_active: false }));
    await submit().expect(502);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('does not create a list after a rejected activation', async () => {
    api.get.mockResolvedValueOnce(ok([inactive]));
    api.post.mockResolvedValueOnce(rejection('Sub tarif not found'));
    await submit().expect(502);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([update]);
  });

  it('requires the package to be active on readback even after an update success', async () => {
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation((path) =>
      path === packages ? ok([inactive]) : get(path),
    );
    await submit().expect(502);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([update]);
  });

  it('does not create anything when the package lookup fails', async () => {
    api.get.mockRejectedValueOnce(new Error('timeout'));
    await submit().expect(502);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('does not replay a list request with an uncertain result', async () => {
    api.post.mockRejectedValueOnce(new Error('timeout'));
    await submit().expect(502);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([add]);
  });

  it('does not repeat activation or creation when recovery is followed by another rejection', async () => {
    api.get
      .mockResolvedValueOnce(ok([active]))
      .mockResolvedValueOnce(ok([inactive]));
    api.post
      .mockResolvedValueOnce(rejection('Package not active'))
      .mockResolvedValueOnce(ok(active))
      .mockResolvedValueOnce(rejection('Package not active'));
    await submit().expect(400);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([
      add,
      update,
      add,
    ]);
  });

  it('does not retry an ambiguous provider error based on its message alone', async () => {
    api.get
      .mockResolvedValueOnce(ok([active]))
      .mockResolvedValueOnce(ok([inactive]));
    api.post.mockResolvedValueOnce({
      data: {
        status: 'error',
        data: null,
        errors: [{ code: 503, message: 'Package not active' }],
      },
    });
    await submit().expect(400);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([add]);
  });

  it('treats success without a list ID as unconfirmed', async () => {
    api.post.mockResolvedValueOnce(ok({}));
    await submit().expect(502);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([add]);
  });

  it('does not change package status for a geo error', async () => {
    api.post.mockResolvedValueOnce(rejection('Invalid region name'));
    await submit().expect(400);
    expect(api.post.mock.calls.map(([path]) => path)).toEqual([add]);
  });
});
