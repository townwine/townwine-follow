import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

// Store only completed aggregate counts alongside the persistent SQLite file.
function snapshotPath(shop: string) {
  const db = process.env.DATABASE_URL;
  if (!db?.startsWith('file:/')) return null;
  const key = createHash('sha256').update(shop).digest('hex');
  return join(dirname(db.slice(5).split('?')[0]), 'inventory-v1-' + key + '.json');
}

function restoreCounts(shop: string): SoldCountCacheEntry | undefined {
  const path = snapshotPath(shop);
  if (!path) return;
  try {
    const { savedAt, entries } = JSON.parse(readFileSync(path, 'utf8'));
    const age = Date.now() - savedAt;
    if (!Number.isSafeInteger(savedAt) || age < 0 || age > 15 * 60_000) return;
    const value = new Map<string, number>(entries);
    if (!value.size) return;
    for (const [key, qty] of value) {
      if (typeof key !== 'string' || !Number.isSafeInteger(qty) || qty < 0) return;
    }
    // Return immediately and use the existing single-flight background refresh.
    return { value, expiresAt: 0, promise: null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[inventory] cache read failed');
  }
}

function persistCounts(shop: string, counts: Map<string, number>) {
  const path = snapshotPath(shop);
  if (!path) return;
  try {
    const tmp = path + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), entries: [...counts] }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    console.warn('[inventory] cache write failed');
  }
}

type AdminGraphqlClient = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

type SoldCountCacheEntry = {
  value: Map<string, number> | null;
  expiresAt: number;
  promise: Promise<Map<string, number>> | null;
};

type SoldCountState = {
  ready: boolean;
  stale: boolean;
  value: Map<string, number> | null;
};

type InventoryVariantNode = {
  id: string;
  createdAt?: string;
  salesUnit?: {value: string} | null;
  legacyResourceId: string | number;
  inventoryPolicy: string;
  inventoryQuantity: number | null;
  availableForSale: boolean;
  inventoryItem: {
    tracked: boolean;
  } | null;
  product: {
    createdAt?: string;
    salesUnit?: {value: string} | null;
    hideCounts?: {value: string} | null;
    id: string;
    handle: string;
    title: string;
  } | null;
} | null;

type OrdersQueryResponse = {
  orders: {
    nodes: Array<{
      id: string;
      createdAt: string;
      lineItems: {
        pageInfo?: {hasNextPage:boolean;endCursor:string|null};
        nodes: Array<{
          currentQuantity: number;
          title: string;
          variantTitle: string | null;
          variant: {
            id: string;
          } | null;
        }>;
      };
    }>;
    pageInfo: {
      hasNextPage: boolean;
      endCursor: string | null;
    };
  };
};

type VariantsQueryResponse = {
  nodes: InventoryVariantNode[];
};

export type InventorySnapshot = {
  variantId: string;
  legacyVariantId: string;
  productId: string;
  productHandle: string;
  productTitle: string;
  salesUnit: "병" | "세트";
  hideCounts: boolean;
  inventoryTracked: boolean;
  inventoryPolicy: string;
  availableForSale: boolean;
  soldCount: number;
  soldCountPending: boolean;
  totalInventory: number;
  remainingInventory: number;
  progressPercent: number;
};

const ORDERS_PAGE_SIZE = 50;
const ORDER_LINE_ITEMS_PAGE_SIZE = 5;
const ADMIN_QUERY_MAX_ATTEMPTS = 4;
const ADMIN_QUERY_RETRY_BASE_MS = 400;
const SOLD_COUNT_CACHE_TTL_MS = 120_000;
const SOLD_COUNT_CACHE_STALE_TTL_MS = 20_000;
const VARIANT_CHUNK_SIZE = 100;
const soldCountCache = new Map<string, SoldCountCacheEntry>();

// Explicitly verified historical line-item identity. Never fuzzy-match orphaned
// orders to the catalogue: similarly named products can belong to other campaigns.
const LEGACY_LINE_ITEM_LINKS = [{
  productId: "gid://shopify/Product/15500493521186",
  variantId: "gid://shopify/ProductVariant/68214756409634",
  historicalTitle: "2026.12.11 EUROLIFE24(아이추워님 pick) - Domaine de la Pierre Gravee Vouvray 'Inspirations' 2023",
}];

function orphanedLineItemKey(title: string, variantTitle: string | null) {
  return `orphan:${JSON.stringify([title, variantTitle || "Default Title"])}`;
}

function clampQuantity(value: number | null | undefined) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 0;
  }

  return Math.max(0, value);
}

function normalizeShop(value: string | null | undefined) {
  return String(value || "").trim().toLowerCase();
}

function isThrottleMessage(value: unknown) {
  return /throttled/i.test(String(value || ""));
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(attempt: number) {
  return ADMIN_QUERY_RETRY_BASE_MS * attempt;
}

function chunkArray<TItem>(items: TItem[], size: number) {
  const chunks: TItem[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function normalizeVariantId(value: string) {
  const trimmedValue = String(value || "").trim();

  if (!trimmedValue) {
    return "";
  }

  if (trimmedValue.startsWith("gid://shopify/ProductVariant/")) {
    return trimmedValue;
  }

  const numericMatch = trimmedValue.match(/\d+/g);
  const numericId = numericMatch?.[numericMatch.length - 1];

  if (!numericId) {
    return "";
  }

  return `gid://shopify/ProductVariant/${numericId}`;
}

function toLegacyVariantId(variantId: string | number) {
  const rawValue = String(variantId || "").trim();

  if (!rawValue) {
    return "";
  }

  if (!rawValue.startsWith("gid://")) {
    return rawValue;
  }

  const parts = rawValue.split("/");
  return parts[parts.length - 1] || "";
}

async function runAdminQuery<TData>(
  admin: AdminGraphqlClient,
  query: string,
  variables?: Record<string, unknown>,
) {
  for (let attempt = 1; attempt <= ADMIN_QUERY_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await admin.graphql(query, variables ? { variables } : undefined);
      const result = (await response.json()) as {
        data?: TData;
        errors?: Array<{ message?: string }>;
      };
      const messages = result.errors?.map((error) => error.message).filter(Boolean) || [];

      if (
        (isThrottleMessage(messages.join(" ")) || (!response.ok && response.status === 429)) &&
        attempt < ADMIN_QUERY_MAX_ATTEMPTS
      ) {
        await sleep(getRetryDelayMs(attempt));
        continue;
      }

      if (!response.ok || result.errors?.length || !result.data) {
        throw new Error(
          messages.length
            ? messages.join(", ")
            : `Admin query failed with status ${response.status}`,
        );
      }

      return result.data;
    } catch (error) {
      if (isThrottleMessage(error) && attempt < ADMIN_QUERY_MAX_ATTEMPTS) {
        await sleep(getRetryDelayMs(attempt));
        continue;
      }

      throw error;
    }
  }

  throw new Error("Admin query failed after retries");
}

async function fetchVariants(
  admin: AdminGraphqlClient,
  variantIds: string[],
) {
  const chunks = chunkArray(variantIds, VARIANT_CHUNK_SIZE);
  const nodes: InventoryVariantNode[] = [];

  for (const chunk of chunks) {
    const data = await runAdminQuery<VariantsQueryResponse>(
      admin,
      `#graphql
        query InventoryVariants($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on ProductVariant {
              id
              legacyResourceId
              salesUnit: metafield(namespace: "custom", key: "sales_unit") { value }
              createdAt
              inventoryPolicy
              inventoryQuantity
              availableForSale
              inventoryItem {
                tracked
              }
              product {
                createdAt
                salesUnit: metafield(namespace: "custom", key: "sales_unit") { value }
                hideCounts: metafield(namespace: "custom", key: "inventory_visibility") { value }
                id
                handle
                title
              }
            }
          }
        }
      `,
      { ids: chunk },
    );

    nodes.push(...data.nodes);
  }

  return nodes.filter((node): node is Exclude<InventoryVariantNode, null> => {
    return Boolean(node?.id && node.product?.id);
  });
}

async function fetchSoldCounts(
  admin: AdminGraphqlClient,
  since?: string,
  onPage?: (through: number, counts: Map<string, number>) => void,
) {
  const soldCounts = new Map<string, number>();
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const data: OrdersQueryResponse = await runAdminQuery<OrdersQueryResponse>(
      admin,
      `#graphql
        query InventoryOrders($after: String, $filter: String!) {
          orders(
            first: ${ORDERS_PAGE_SIZE}
            after: $after
            sortKey: CREATED_AT
            reverse: true
            query: $filter
          ) {
            nodes {
              id
              createdAt
              lineItems(first: ${ORDER_LINE_ITEMS_PAGE_SIZE}) {
                pageInfo {hasNextPage endCursor}
                nodes {
                  currentQuantity
                  title
                  variantTitle
                  variant {
                    ... on ProductVariant {
                      id
                    }
                  }
                }
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
      { after: cursor, filter: since ? "status:any created_at:>='"+since+"'" : "status:any" },
    );

    for (const order of data.orders.nodes) {
      const lines = order.lineItems.nodes;
      let page = order.lineItems.pageInfo;
      while (page?.hasNextPage) {
        if (!page.endCursor) throw Error("Missing line cursor");
        const extra = await runAdminQuery<{order: OrdersQueryResponse["orders"]["nodes"][number]}>(
          admin, `query RemainingInventoryLines($id: ID!, $after: String!) {
            order(id: $id) { lineItems(first: 100, after: $after) {
              nodes { currentQuantity title variantTitle variant { id } }
              pageInfo { hasNextPage endCursor }
            } }
          }`, {id:order.id,after:page.endCursor});
        lines.push(...extra.order.lineItems.nodes);
        page = extra.order.lineItems.pageInfo;
      }
      for (const lineItem of lines) {
        // Preserve disconnected historical lines in the cache as well. Recovery
        // is applied only to explicitly verified product/variant identities below.
        const variantId = lineItem.variant?.id ||
          orphanedLineItemKey(lineItem.title, lineItem.variantTitle);

        const currentSoldCount = soldCounts.get(variantId) || 0;
        soldCounts.set(
          variantId,
          currentSoldCount + clampQuantity(lineItem.currentQuantity),
        );
      }
    }

    hasNextPage = data.orders.pageInfo.hasNextPage;
    const next = data.orders.pageInfo.endCursor;
    if (hasNextPage && (!next || next === cursor)) throw Error("Invalid order cursor");
    cursor = next;
    const last = data.orders.nodes.at(-1);
    if (hasNextPage && last) onPage?.(Date.parse(last.createdAt), soldCounts);
    if (hasNextPage && onPage) await sleep(150);
  }

  return soldCounts;
}

// Orders are newest first. Only publish counts after crossing a variant's
// creation time, including all lines and all orders tied at that timestamp.
type Scan = {
  through: number;
  counts: Map<string, number> | null;
  listeners: Set<() => void>;
};
const scans = new Map<string, Scan>();

function coveredCounts(scan: Scan | undefined, variant: NonNullable<InventoryVariantNode>) {
  if (!scan?.counts || !variant.createdAt) return null;
  // A replaced variant can have older disconnected lines on the same product.
  // Require coverage of the entire product lifetime for that verified link.
  const historical = LEGACY_LINE_ITEM_LINKS.some(link =>
    link.variantId === variant.id && link.productId === variant.product?.id);
  const start = historical
    ? Math.min(Date.parse(variant.createdAt), Date.parse(variant.product?.createdAt || ""))
    : Date.parse(variant.createdAt);
  return start > scan.through ? scan.counts : null;
}

function waitForCoverage(scan: Scan, variants: NonNullable<InventoryVariantNode>[]) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      scan.listeners.delete(check);
      resolve();
    };
    const check = () => {
      if (scan.through === -Infinity || variants.every(v => coveredCounts(scan, v))) finish();
    };
    const timer = setTimeout(finish, 1200);
    scan.listeners.add(check);
    check();
  });
}

async function scheduleSoldCountRefresh(params: {
  admin: AdminGraphqlClient;
  shop: string;
}) {
  const cacheKey = normalizeShop(params.shop);

  if (!cacheKey) {
    return fetchSoldCounts(params.admin);
  }

  const cachedEntry = soldCountCache.get(cacheKey);

  if (cachedEntry?.promise) {
    return cachedEntry.promise;
  }

  const scan: Scan = {through: Infinity, counts: null, listeners: new Set()};
  scans.set(cacheKey, scan);
  const refreshPromise = fetchSoldCounts(params.admin, undefined, (through, counts) => {
    scan.through = through;
    scan.counts = counts;
    scan.listeners.forEach(check => check());
  });

  soldCountCache.set(cacheKey, {
    value: cachedEntry?.value ?? null,
    expiresAt: cachedEntry?.expiresAt ?? 0,
    promise: refreshPromise,
  });

  try {
    const soldCounts = await refreshPromise;
    persistCounts(cacheKey, soldCounts);

    soldCountCache.set(cacheKey, {
      value: soldCounts,
      expiresAt: Date.now() + SOLD_COUNT_CACHE_TTL_MS,
      promise: null,
    });

    return soldCounts;
  } catch (error) {
    if (cachedEntry?.value) {
      soldCountCache.set(cacheKey, {
        value: cachedEntry.value,
        expiresAt: Date.now() + SOLD_COUNT_CACHE_STALE_TTL_MS,
        promise: null,
      });

      return cachedEntry.value;
    }

    soldCountCache.delete(cacheKey);
    throw error;
  } finally {
    scans.delete(cacheKey);
    scan.through = -Infinity;
    scan.listeners.forEach(check => check());
  }
}

async function getCachedSoldCounts(params: {
  admin: AdminGraphqlClient;
  shop: string;
}): Promise<SoldCountState> {
  const cacheKey = normalizeShop(params.shop);

  if (!cacheKey) {
    return {
      ready: true,
      stale: false,
      value: await fetchSoldCounts(params.admin),
    };
  }

  const now = Date.now();
  const cachedEntry = soldCountCache.get(cacheKey) ?? restoreCounts(cacheKey);
  if (cachedEntry && !soldCountCache.has(cacheKey)) soldCountCache.set(cacheKey, cachedEntry);

  if (cachedEntry?.value && cachedEntry.expiresAt > now) {
    return {
      ready: true,
      stale: false,
      value: cachedEntry.value,
    };
  }

  if (cachedEntry?.value) {
    void scheduleSoldCountRefresh(params).catch((error: unknown) => {
      console.error("[inventory] sold count refresh failed", {
        shop: cacheKey,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });

    return {
      ready: true,
      stale: true,
      value: cachedEntry.value,
    };
  }

  if (!cachedEntry?.promise) {
    void scheduleSoldCountRefresh(params).catch((error: unknown) => {
      console.error("[inventory] sold count warm-up failed", {
        shop: cacheKey,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    });
  }

  return {
    ready: false,
    stale: true,
    value: null,
  };
}

// A variant cannot have sales before its creation. Keep this bounded
// window separate so it can never replace an older product's lifetime totals.
const recentSales = new Map<string, SoldCountCacheEntry>();
const recentWindow = 3 * 86400000;
async function recentCounts(admin: AdminGraphqlClient, shop: string) {
  const key = normalizeShop(shop);
  let entry = recentSales.get(key);
  if (!entry) {
    entry = {value:null,expiresAt:0,promise:null};
    recentSales.set(key,entry);
  }
  const current = entry;
  if (!current.promise && Date.now() >= current.expiresAt) {
    const since = new Date(Date.now()-recentWindow-60000).toISOString();
    current.promise = fetchSoldCounts(admin,since).then(counts=>{
      current.value=counts;
      current.expiresAt=Date.now()+30000;
      return counts;
    }).catch(error=>{
      console.error("[inventory] recent orders refresh failed",String(error));
      current.expiresAt=Date.now()+3000;
      current.value=null;
      return new Map<string,number>();
    }).finally(()=>{current.promise=null;});
  }
  if (current.promise) {
    // Allow a typical multi-page query to finish on the first request.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        current.promise,
        new Promise<void>(resolve => { timer = setTimeout(resolve, 2800); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (current.promise) return null;
  }
  return current.value;
}

export async function getInventorySnapshots(params: {
  admin: AdminGraphqlClient;
  shop?: string;
  variantIds: string[];
}) {
  const normalizedVariantIds = Array.from(
    new Set(params.variantIds.map(normalizeVariantId).filter(Boolean)),
  );

  if (!normalizedVariantIds.length) {
    return [];
  }

  const variants = await fetchVariants(params.admin, normalizedVariantIds);
  const cutoff = Date.now()-recentWindow;
  const recent = (v:NonNullable<InventoryVariantNode>) => Boolean(params.shop && v.createdAt && Date.parse(v.createdAt)>=cutoff);
  const older = variants.filter(v => !recent(v));
  const freshRequest = variants.some(recent) ? recentCounts(params.admin, params.shop!) : null;
  const shopKey = normalizeShop(params.shop);
  let soldCountState: SoldCountState = {
    ready: false,
    stale: true,
    value: null,
  };

  try {
    if (older.length) soldCountState = await getCachedSoldCounts({
      admin: params.admin,
      shop: params.shop || "",
    });
  } catch (error) {
    console.error("[inventory] failed to refresh sold counts, falling back to inventory-only snapshots", {
      shop: params.shop || "",
      variantCount: normalizedVariantIds.length,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }

  const pending = scans.get(shopKey);
  const [fresh] = await Promise.all([
    freshRequest,
    pending && older.length && !soldCountState.value ? waitForCoverage(pending, older) : null,
  ]);
  const complete = soldCountCache.get(shopKey)?.value ?? soldCountState.value;
  return variants.map<InventorySnapshot>((variant) => {
    // A full-history snapshot can predate this sale. Returning it as final
    // during a recent scan suppresses the storefront's automatic retry.
    const values = recent(variant)
      ? fresh
      : complete ?? coveredCounts(scans.get(shopKey), variant);
    const soldCounts = values || new Map<string,number>();
    const soldCountPending = !values;
    const remainingInventory = clampQuantity(variant.inventoryQuantity);
    const legacyLink = LEGACY_LINE_ITEM_LINKS.find((link) =>
      link.variantId === variant.id &&
      link.productId === variant.product?.id,
    );
    const recoveredSoldCount = legacyLink
      ? clampQuantity(soldCounts.get(orphanedLineItemKey(legacyLink.historicalTitle, null)))
      : 0;
    const soldCount = clampQuantity(soldCounts.get(variant.id)) + recoveredSoldCount;
    const totalInventory = soldCountPending
      ? remainingInventory
      : remainingInventory + soldCount;
    const progressPercent =
      !soldCountPending && totalInventory > 0
        ? Math.min(
            100,
            Math.round((soldCount / totalInventory) * 100),
          )
        : 0;

    const hideCounts = variant.product?.hideCounts?.value === '비공개';
    return {
      hideCounts,
      salesUnit: (variant.salesUnit?.value || variant.product?.salesUnit?.value) === "세트" ? "세트" : "병",
      variantId: variant.id,
      legacyVariantId: toLegacyVariantId(variant.legacyResourceId),
      productId: variant.product?.id || "",
      productHandle: variant.product?.handle || "",
      productTitle: variant.product?.title || "",
      inventoryTracked: Boolean(variant.inventoryItem?.tracked),
      inventoryPolicy: variant.inventoryPolicy,
      availableForSale: Boolean(variant.availableForSale),
      soldCount: hideCounts ? 0 : soldCount,
      soldCountPending: !hideCounts && soldCountPending,
      totalInventory: hideCounts ? 0 : totalInventory,
      remainingInventory,
      progressPercent: hideCounts ? 0 : progressPercent,
    };
  });
}
