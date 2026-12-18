/**
 * Demo session catalog — the visitor's current in-session product state.
 *
 * The demo server is stateless: every visitor starts from MOCK_PRODUCTS and
 * executed changes live only in the browser. So that a second edit diffs
 * from the result of the first, demo clients send the mutable fields of
 * their current catalog with planning requests. The server validates them
 * here and overlays them onto the seed. Names, categories, images and the
 * SKU list always come from the seed, so a client can only report prices,
 * promo state and inventory for products that already exist.
 *
 * Only demo request paths read this. Signed-in routes never accept it.
 */

import { z } from "zod/v4";

import { formatPrice, parsePrice } from "@/lib/price";

import { MOCK_PRODUCTS, mockProductRecords, type MockProduct } from "./mock-data";

const money = z.number().positive().max(1_000_000);

export const DemoCatalogItemSchema = z.object({
  sku: z.string().regex(/^STR-\d{3}$/),
  price: money,
  promoPrice: money.nullable(),
  promoActive: z.boolean(),
  inventory: z.string().regex(/^(?:\d{1,7}|in_stock|low_stock|out_of_stock|discontinued|pre_order)$/),
});

export const DemoCatalogSchema = z
  .array(DemoCatalogItemSchema)
  .max(MOCK_PRODUCTS.length)
  .refine((items) => new Set(items.map((i) => i.sku)).size === items.length, "Duplicate SKU");

export type DemoCatalogItem = z.infer<typeof DemoCatalogItemSchema>;

/** The subset of a workspace Product that the demo catalog carries. */
export interface CatalogSource {
  sku: string;
  price: number;
  promoPrice: number | null;
  promoStatus: "active" | "inactive";
  inventory: string;
}

/** Client side: the current products as a catalog. Invalid rows are dropped. */
export function toDemoCatalog(products: readonly CatalogSource[]): DemoCatalogItem[] {
  const items: DemoCatalogItem[] = [];
  for (const p of products) {
    const parsed = DemoCatalogItemSchema.safeParse({
      sku: p.sku,
      price: p.price,
      promoPrice: p.promoPrice,
      promoActive: p.promoStatus === "active",
      inventory: p.inventory,
    });
    if (parsed.success && !items.some((i) => i.sku === parsed.data.sku)) items.push(parsed.data);
  }
  return items;
}

/**
 * Server side: the seed catalog with the client's current values applied.
 * SKUs the client did not send keep their seed values; unknown SKUs are ignored.
 */
export function resolveDemoCatalog(items?: readonly DemoCatalogItem[]): MockProduct[] {
  if (!items || items.length === 0) return MOCK_PRODUCTS;
  const bySku = new Map(items.map((i) => [i.sku, i]));
  return MOCK_PRODUCTS.map((seed) => {
    const current = bySku.get(seed.SKU);
    if (!current) return seed;
    return {
      ...seed,
      "Base Price": current.price,
      "Promo Price": current.promoPrice === null ? "" : formatPrice(current.promoPrice),
      "Promo Active": current.promoActive ? "TRUE" : "FALSE",
      Inventory: current.inventory,
    };
  });
}

/** Product rows in the shape proactive checks and the Reader expect. */
export function catalogRecords(catalog: readonly MockProduct[]): Record<string, string>[] {
  return mockProductRecords(catalog);
}

/** One-line summary of a product's current state. */
export function describeProduct(p: MockProduct): string {
  const promo = parsePrice(p["Promo Price"]);
  const promoText = promo === null ? "no promo price" : `Promo Price ${formatPrice(promo)}`;
  return `${p.Name} (${p.SKU}): Base Price ${formatPrice(p["Base Price"])}, ${promoText}, Promo Active ${p["Promo Active"]}, Inventory ${p.Inventory}.`;
}
