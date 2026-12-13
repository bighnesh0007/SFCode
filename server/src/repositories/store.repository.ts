/** Purchases and equipped cosmetics. */
import { and, eq, inArray, like, sql } from "drizzle-orm";
import type { PgDatabase } from "../data/postgres/client.ts";
import { storePurchases, userEquipped } from "../data/postgres/schema.ts";

export type PurchaseOutcome = "bought" | "owned" | "insufficient";

export interface StoreRepository {
  owned(userId: string): Promise<string[]>;
  /** The UTC purchase day (YYYY-MM-DD) of each Streak Freeze the user bought. */
  freezeDays(userId: string): Promise<string[]>;
  spent(userId: string): Promise<number>;
  /**
   * Buys if `earned - spent >= price`, atomically. A per-user advisory lock
   * serialises purchases and `spent` is re-read under it, so two concurrent
   * buys can't both spend the same coins.
   */
  purchase(userId: string, itemId: string, price: number, earned: number): Promise<PurchaseOutcome>;
  equipped(userIds: string[]): Promise<Map<string, Record<string, string>>>;
  equip(userId: string, slot: string, itemId: string): Promise<void>;
  /** Takes `itemId` off; a different item worn in its slot stays on. */
  unequip(userId: string, slot: string, itemId: string): Promise<void>;
  /** How many people own each item. */
  ownerCounts(): Promise<Map<string, number>>;
}

export class PgStoreRepository implements StoreRepository {
  constructor(private readonly db: PgDatabase) {}

  async owned(userId: string): Promise<string[]> {
    return (await this.db.select({ id: storePurchases.itemId }).from(storePurchases).where(eq(storePurchases.userId, userId))).map((r) => r.id);
  }

  async freezeDays(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ day: sql<string>`to_char(${storePurchases.purchasedAt} at time zone 'UTC', 'YYYY-MM-DD')` })
      .from(storePurchases)
      .where(and(eq(storePurchases.userId, userId), like(storePurchases.itemId, "streak-freeze-%")));
    return rows.map((r) => r.day);
  }

  async spent(userId: string): Promise<number> {
    const [row] = await this.db.select({ n: sql<number>`coalesce(sum(${storePurchases.price}), 0)::int` }).from(storePurchases).where(eq(storePurchases.userId, userId));
    return row?.n ?? 0;
  }

  async purchase(userId: string, itemId: string, price: number, earned: number): Promise<PurchaseOutcome> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"store:" + userId}))`);
      const already = await tx.select({ id: storePurchases.itemId }).from(storePurchases).where(and(eq(storePurchases.userId, userId), eq(storePurchases.itemId, itemId))).limit(1);
      if (already.length > 0) return "owned";
      const [row] = await tx.select({ n: sql<number>`coalesce(sum(${storePurchases.price}), 0)::int` }).from(storePurchases).where(eq(storePurchases.userId, userId));
      if (earned - (row?.n ?? 0) < price) return "insufficient";
      await tx.insert(storePurchases).values({ userId, itemId, price });
      return "bought";
    });
  }

  async equipped(userIds: string[]): Promise<Map<string, Record<string, string>>> {
    const out = new Map<string, Record<string, string>>();
    if (userIds.length === 0) return out;
    for (const r of await this.db.select().from(userEquipped).where(inArray(userEquipped.userId, userIds))) {
      out.set(r.userId, { ...(out.get(r.userId) ?? {}), [r.slot]: r.itemId });
    }
    return out;
  }

  async equip(userId: string, slot: string, itemId: string): Promise<void> {
    await this.db.insert(userEquipped).values({ userId, slot, itemId }).onConflictDoUpdate({ target: [userEquipped.userId, userEquipped.slot], set: { itemId } });
  }

  async unequip(userId: string, slot: string, itemId: string): Promise<void> {
    await this.db.delete(userEquipped).where(and(eq(userEquipped.userId, userId), eq(userEquipped.slot, slot), eq(userEquipped.itemId, itemId)));
  }

  async ownerCounts(): Promise<Map<string, number>> {
    const rows = await this.db.select({ itemId: storePurchases.itemId, n: sql<number>`count(*)::int` }).from(storePurchases).groupBy(storePurchases.itemId);
    return new Map(rows.map((r) => [r.itemId, r.n]));
  }
}
