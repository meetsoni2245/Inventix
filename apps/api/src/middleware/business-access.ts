import type { RequestHandler, Router } from 'express';

export const businessAccessUnavailable: RequestHandler = (_req, res): void => {
  res.status(503).json({
    error: {
      message: 'Business access is unavailable until organization authorization is enabled',
    },
  });
};

export const BUSINESS_ROUTER_MOUNTS = [
  ['inventory', '/inventory'],
  ['products', '/products'],
  ['sales', '/sales'],
  ['stockEvents', '/stock-events'],
  ['suppliers', '/suppliers'],
  ['purchaseOrders', '/purchase-orders'],
  ['returns', '/returns'],
  ['forecasts', '/forecasts'],
  ['replenishments', '/replenishments'],
  ['ai', '/ai'],
] as const;

export type BusinessRouterName = (typeof BUSINESS_ROUTER_MOUNTS)[number][0];

export type BusinessRouters = Record<BusinessRouterName, Router>;
export type BusinessRouterExclusion = BusinessRouterName;

export function mountContainedBusinessRouters(
  parent: Router,
  authenticate: RequestHandler,
  businessRouters: BusinessRouters,
  excluded: readonly BusinessRouterExclusion[] = []
): void {
  for (const [name, mountPath] of BUSINESS_ROUTER_MOUNTS) {
    if (excluded.includes(name)) {
      continue;
    }
    parent.use(mountPath, authenticate, businessAccessUnavailable, businessRouters[name]);
  }
}
