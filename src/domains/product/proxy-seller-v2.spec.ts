import { ConfigService } from '@nestjs/config';
import { ProviderOrderRejectedException } from './provider-order-rejected.exception';
import { ProductService } from './product.service';

describe('Proxy-Seller v2 purchase contract', () => {
  it('uses v2 for both resident and nonresident provider requests', async () => {
    const service = new ProductService(
      new ConfigService({ PROXY_SELLER: 'test-key' }),
      {} as any,
    );
    const api = (service as any).proxySeller;
    const baseUrls: string[] = [];
    const adapter = jest.fn(async (config: { baseURL?: string }) => {
      baseUrls.push(config.baseURL ?? '');
      return {
        data: { status: 'success', data: [] },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    });

    await api.get('/residentsubuser/packages', { adapter });
    await api.get('/proxy/list/isp', { adapter });

    expect(baseUrls).toEqual([
      'https://proxy-seller.com/personal/api/v2/test-key',
      'https://proxy-seller.com/personal/api/v2/test-key',
    ]);
  });

  it('serves the purchase catalog locally without calling Proxy-Seller', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const get = jest.fn();
    (service as any).proxySeller.get = get;

    await expect(service.getProductReference()).resolves.toMatchObject({
      status: 'success',
      isp: {
        country: expect.arrayContaining([
          expect.objectContaining({ id: 'USA' }),
        ]),
      },
      ipv6: {
        country: expect.arrayContaining([
          expect.objectContaining({ id: 'DEU' }),
        ]),
      },
      resident: {
        tariffs: expect.arrayContaining([
          expect.objectContaining({ id: 25208 }),
          expect.objectContaining({ id: 25209 }),
        ]),
      },
    });
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps the local catalog stable between requests', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const first = await service.getProductReference();
    await expect(service.getProductReference()).resolves.toEqual(first);
  });

  it('serves resident tariff references locally without calling Proxy-Seller', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.get = jest.fn();
    await expect(
      service.getProductReferenceByType('resident'),
    ).resolves.toMatchObject({
      status: 'success',
      targets: [],
      tariffs: expect.arrayContaining([
        { id: 25208, name: '1 Gb', personal: true },
        { id: 25209, name: '3 Gb', personal: true },
      ]),
    });
    expect(api.get).not.toHaveBeenCalled();
  });

  it('uses the v2 API and selects provider balance for nonresident orders', async () => {
    const service = new ProductService(
      new ConfigService({ PROXY_SELLER: 'test-key' }),
      {} as any,
    );
    const api = (service as any).proxySeller;
    expect(api.defaults.baseURL).toBe(
      'https://proxy-seller.com/personal/api/v2/test-key',
    );
    api.post = jest.fn().mockResolvedValue({
      data: {
        status: 'success',
        data: {
          orderId: 123,
          listBaseOrderNumbers: ['NS-123'],
        },
      },
    });
    await service.placeOrder({
      type: 'isp',
      userId: 'customer',
      paymentId: 1,
      countryId: 1,
      periodId: '1m',
      quantity: 1,
    } as any);
    expect(api.post).toHaveBeenCalledWith(
      '/order/make',
      expect.objectContaining({
        paymentId: 'balance',
        sectionCode: 'isp',
      }),
    );
  });

  it('classifies an explicit upstream rejection as safe to retry', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockRejectedValue({
      isAxiosError: true,
      response: { status: 403, data: { message: 'Forbidden' } },
    });

    await expect(
      service.placeOrder({
        type: 'ipv6',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'GBR',
        periodId: '1m',
        paymentId: 1,
        quantity: 13,
        protocol: 'SOCKS5',
      } as any),
    ).rejects.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('does not classify an upstream server error as safe to retry', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockRejectedValue({
      isAxiosError: true,
      response: { status: 502 },
    });

    await expect(
      service.placeOrder({
        type: 'ipv6',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'GBR',
        periodId: '1m',
        paymentId: 1,
        quantity: 13,
        protocol: 'SOCKS5',
      } as any),
    ).rejects.not.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('classifies a provider business error as safe to retry', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: {
        status: 'error',
        errors: [{ message: 'Order cannot be fulfilled' }],
      },
    });

    await expect(
      service.placeOrder({
        type: 'isp',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'USA',
        periodId: '1m',
        paymentId: 1,
        quantity: 1,
      } as any),
    ).rejects.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('keeps a malformed success response for manual reconciliation', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: {} },
    });

    await expect(
      service.placeOrder({
        type: 'isp',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'USA',
        periodId: '1m',
        paymentId: 1,
        quantity: 1,
      } as any),
    ).rejects.not.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('keeps a malformed response without a status for manual reconciliation', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({ data: {} });

    await expect(
      service.placeOrder({
        type: 'isp',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'USA',
        periodId: '1m',
        paymentId: 1,
        quantity: 1,
      } as any),
    ).rejects.not.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('does not classify a no-response transport failure as safe to retry', async () => {
    const service = new ProductService(new ConfigService(), {} as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockRejectedValue({
      isAxiosError: true,
      request: {},
      message: 'timeout',
    });

    await expect(
      service.placeOrder({
        type: 'ipv6',
        orderId: 'local-order',
        userId: 'customer',
        countryId: 'GBR',
        periodId: '1m',
        paymentId: 1,
        quantity: 13,
        protocol: 'SOCKS5',
      } as any),
    ).rejects.not.toBeInstanceOf(ProviderOrderRejectedException);
  });

  it('selects provider balance when extending an ISP proxy', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
          end_date: '30.10.2026',
        }),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest
      .spyOn(service, 'getActiveProxyList')
      .mockResolvedValueOnce({
        status: 'success',
        data: {
          items: [{ id: '42', orderId: 'order', date_end: '30.10.2026' }],
        },
      } as any)
      .mockResolvedValue({
        status: 'success',
        data: {
          items: [{ id: '42', orderId: 'order', date_end: '29.11.2026' }],
        },
      } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: { orderId: 42 } },
    });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await service.prolongProxy({
        orderId: 'order',
        type: 'isp',
        id: '42',
        periodId: '1m',
        user: { id: 'customer' },
      } as any);
      expect(api.post).toHaveBeenCalledWith(
        '/prolong/make/isp',
        expect.objectContaining({
          paymentId: 'balance',
          ids: ['42'],
        }),
      );
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('renews two owned ISP addresses as an array and records one atomic charge', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
          end_date: '26.10.2026',
          quantity: 2,
          periodDays: '30',
          proxyType: 'HTTPS',
          goal: 'test',
        }),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest
      .spyOn(service, 'getActiveProxyList')
      .mockResolvedValueOnce({
        status: 'success',
        data: {
          items: [
            { id: 'ip-1', orderId: 'order', date_end: '26.10.2026' },
            { id: 'ip-2', orderId: 'order', date_end: '26.10.2026' },
          ],
        },
      } as any)
      .mockResolvedValue({
        status: 'success',
        data: {
          items: [
            { id: 'ip-1', orderId: 'order', date_end: '25.11.2026' },
            { id: 'ip-2', orderId: 'order', date_end: '25.11.2026' },
          ],
        },
      } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: { orderId: 'renewal-1' } },
    });
    await service.prolongProxy({
      orderId: 'order',
      type: 'isp',
      id: 'ip-1, ip-2',
      periodId: '1m',
      user: { id: 'customer' },
    } as any);
    expect(api.post).toHaveBeenCalledWith('/prolong/make/isp', {
      ids: ['ip-1', 'ip-2'],
      periodId: '1m',
      paymentId: 'balance',
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'customer', balance: { gte: 4.8 } },
      data: { balance: { decrement: 4.8 } },
    });
    expect(prisma.order.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'renewal-1',
        totalPrice: 4.8,
        proxySellerId: null,
        end_date: '25.11.2026',
      }),
    });
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: { end_date: '25.11.2026' },
    });
  });

  it('renews a complete IPv6 order using its provider order ID', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'local-order',
          userId: 'customer',
          type: 'ipv6',
          end_date: '25.11.2026',
          quantity: 2,
        }),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({ id: 'renewal' }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest
      .spyOn(service, 'getActiveProxyList')
      .mockResolvedValueOnce({
        status: 'success',
        data: {
          items: [
            {
              id: 'ip-1',
              order_id: 'provider-order',
              orderId: 'local-order',
              date_end: '25.11.2026',
            },
            {
              id: 'ip-2',
              order_id: 'provider-order',
              orderId: 'local-order',
              date_end: '25.11.2026',
            },
          ],
        },
      } as any)
      .mockResolvedValue({
        status: 'success',
        data: {
          items: [
            {
              id: 'ip-1',
              order_id: 'provider-order',
              orderId: 'local-order',
              date_end: '25.12.2026',
            },
            {
              id: 'ip-2',
              order_id: 'provider-order',
              orderId: 'local-order',
              date_end: '25.12.2026',
            },
          ],
        },
      } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: { orderId: 'provider-renewal' } },
    });

    await service.prolongProxy({
      orderId: 'local-order',
      type: 'ipv6',
      id: ['ip-1', 'ip-2'],
      periodId: '1m',
      user: { id: 'customer' },
    } as any);

    expect(api.post).toHaveBeenCalledWith('/prolong/make/ipv6', {
      orderIds: ['provider-order'],
      periodId: '1m',
      paymentId: 'balance',
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'customer', balance: { gte: 0.16 } },
      data: { balance: { decrement: 0.16 } },
    });
  });

  it('rejects a partial IPv6 order before charging or contacting the provider', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'local-order',
          userId: 'customer',
          type: 'ipv6',
          end_date: '25.11.2026',
        }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest.spyOn(service, 'getActiveProxyList').mockResolvedValue({
      status: 'success',
      data: {
        items: [
          {
            id: 'ip-1',
            order_id: 'provider-order',
            orderId: 'local-order',
            date_end: '25.11.2026',
          },
          {
            id: 'ip-2',
            order_id: 'provider-order',
            orderId: 'local-order',
            date_end: '25.11.2026',
          },
        ],
      },
    } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      data: { status: 'error', errors: [{ message: 'partial selection' }] },
    });

    await expect(
      service.prolongProxy({
        orderId: 'local-order',
        type: 'ipv6',
        id: ['ip-1'],
        periodId: '1m',
        user: { id: 'customer' },
      } as any),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('rejects addresses from another order before charging or contacting provider', async () => {
    const prisma = {
      order: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'order', userId: 'customer', type: 'isp' }),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ balance: 10 }) },
      proxyRenewalAttempt: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest.spyOn(service, 'getActiveProxyList').mockResolvedValue({
      status: 'success',
      data: { items: [{ id: 'ip-1', orderId: 'another-order' }] },
    } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn();
    await expect(
      service.prolongProxy({
        orderId: 'order',
        type: 'isp',
        id: ['ip-1'],
        periodId: '1m',
        user: { id: 'customer' },
      } as any),
    ).rejects.toMatchObject({ status: 403 });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('returns reserved funds when Proxy-Seller rejects a batch with HTTP 200', async () => {
    const prisma = {
      order: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'order', userId: 'customer', type: 'isp' }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest.spyOn(service, 'getActiveProxyList').mockResolvedValue({
      status: 'success',
      data: {
        items: [
          { id: 'ip-1', orderId: 'order', date_end: '26.10.2026' },
          { id: 'ip-2', orderId: 'order', date_end: '26.10.2026' },
        ],
      },
    } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn().mockResolvedValue({
      status: 200,
      data: {
        status: 'error',
        data: null,
        errors: [{ code: 0, message: 'IP not found', customData: null }],
      },
    });
    await expect(
      service.prolongProxy({
        orderId: 'order',
        type: 'isp',
        id: ['ip-1', 'ip-2'],
        periodId: '1m',
        user: { id: 'customer' },
      } as any),
    ).rejects.toMatchObject({ status: 502 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'customer' },
      data: { balance: { increment: 4.8 } },
    });
  });

  it('records an attempt before provider submission and blocks retry after an ambiguous timeout', async () => {
    const callOrder: string[] = [];
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
          end_date: '26.10.2026',
        }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn(async () => {
          callOrder.push('reserve');
          return { count: 1 };
        }),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementationOnce(async () => {
            callOrder.push('checkpoint');
            return { id: 'attempt' };
          })
          .mockRejectedValue({ code: 'P2002' }),
        update: jest.fn(),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest.spyOn(service, 'getActiveProxyList').mockResolvedValue({
      status: 'success',
      data: {
        items: [{ id: 'ip-1', orderId: 'order', date_end: '26.10.2026' }],
      },
    } as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn(async () => {
      callOrder.push('provider');
      throw new Error('timeout');
    });
    const request = {
      orderId: 'order',
      type: 'isp',
      id: ['ip-1'],
      periodId: '1m',
      user: { id: 'customer' },
    };
    await expect(service.prolongProxy(request as any)).rejects.toMatchObject({
      status: 502,
    });
    await expect(service.prolongProxy(request as any)).rejects.toMatchObject({
      status: 409,
    });
    expect(callOrder).toEqual(['checkpoint', 'reserve', 'provider']);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('blocks a repeated paid renewal before checking the now lower balance', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
        }),
      },
      user: { findUnique: jest.fn() },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'already-paid',
          status: 'PAID',
        }),
      },
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    const api = (service as any).proxySeller;
    api.post = jest.fn();
    await expect(
      service.prolongProxy({
        orderId: 'order',
        type: 'isp',
        id: ['ip-1'],
        periodId: '1m',
        user: { id: 'customer' },
      } as any),
    ).rejects.toMatchObject({ status: 409 });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps the source expiry aligned with individual ISP addresses after a partial renewal', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
          end_date: '30.10.2026',
          quantity: 2,
          goal: 'test',
          proxyType: 'HTTPS',
        }),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({ id: 'renewal' }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest
      .spyOn(service, 'getActiveProxyList')
      .mockResolvedValueOnce({
        status: 'success',
        data: {
          items: [
            { id: 'ip-1', orderId: 'order', date_end: '2026-10-26' },
            { id: 'ip-2', orderId: 'order', date_end: '2026-10-30' },
          ],
        },
      } as any)
      .mockResolvedValue({
        status: 'success',
        data: {
          items: [
            { id: 'ip-1', orderId: 'order', date_end: '2026-11-25' },
            { id: 'ip-2', orderId: 'order', date_end: '2026-10-30' },
          ],
        },
      } as any);
    (service as any).proxySeller.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: { orderId: 'renewal-provider' } },
    });
    await service.prolongProxy({
      orderId: 'order',
      type: 'isp',
      id: ['ip-1'],
      periodId: '1m',
      user: { id: 'customer' },
    } as any);
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: { end_date: '25.11.2026' },
    });
    expect(prisma.order.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ quantity: 1, end_date: '25.11.2026' }),
    });
  });

  it('keeps a three-month renewal pending if provider delivers only one month', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'order',
          userId: 'customer',
          type: 'isp',
          end_date: '26.10.2026',
        }),
        update: jest.fn(),
        create: jest.fn(),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ balance: 10 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      proxyRenewalAttempt: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'attempt' }),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };
    const service = new ProductService(new ConfigService(), prisma as any);
    jest
      .spyOn(service, 'getActiveProxyList')
      .mockResolvedValueOnce({
        status: 'success',
        data: {
          items: [{ id: 'ip-1', orderId: 'order', date_end: '26.10.2026' }],
        },
      } as any)
      .mockResolvedValue({
        status: 'success',
        data: {
          items: [{ id: 'ip-1', orderId: 'order', date_end: '25.11.2026' }],
        },
      } as any);
    (service as any).proxySeller.post = jest.fn().mockResolvedValue({
      data: { status: 'success', data: { orderId: 'provider-renewal' } },
    });
    await expect(
      service.prolongProxy({
        orderId: 'order',
        type: 'isp',
        id: ['ip-1'],
        periodId: '3m',
        user: { id: 'customer' },
      } as any),
    ).rejects.toMatchObject({ status: 503 });
    expect(prisma.order.create).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.proxyRenewalAttempt.update).toHaveBeenCalledWith({
      where: { id: 'attempt' },
      data: { providerOrderId: 'provider-renewal' },
    });
  });
});
