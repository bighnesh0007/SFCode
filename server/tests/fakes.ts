import type { PurchaseOutcome, StoreRepository } from "../src/repositories/store.repository.ts";
import type { ChallengeSubmissionRepository, SubmissionRecord } from "../src/repositories/challengeSubmission.repository.ts";
import type { GradeResult, SubmissionStatus } from "../src/domain/challenge.ts";
import type { PendingHandshake, SalesforceConnectionRepository, StoredConnection } from "../src/repositories/salesforceConnection.repository.ts";
import type { Clock } from "../src/types/ports.ts";

export class MemoryConnectionRepository implements SalesforceConnectionRepository {
  readonly connections = new Map<string, StoredConnection>();
  readonly pending = new Map<string, PendingHandshake>();

  findByUser(userId: string) {
    return Promise.resolve(this.connections.get(userId) ?? null);
  }
  upsert(conn: Omit<StoredConnection, "connectedAt">) {
    this.connections.set(conn.userId, { ...conn, connectedAt: new Date(0) });
    return Promise.resolve();
  }
  updateTokens(userId: string, tokens: { accessTokenEnc: string; instanceUrl: string; refreshTokenEnc?: string }) {
    const c = this.connections.get(userId);
    if (c) this.connections.set(userId, { ...c, accessTokenEnc: tokens.accessTokenEnc, instanceUrl: tokens.instanceUrl, ...(tokens.refreshTokenEnc ? { refreshTokenEnc: tokens.refreshTokenEnc } : {}) });
    return Promise.resolve();
  }
  delete(userId: string) {
    return Promise.resolve(this.connections.delete(userId));
  }
  savePending(p: PendingHandshake) {
    this.pending.set(p.nonce, p);
    return Promise.resolve();
  }
  consumePending(nonce: string, userId: string, now: Date) {
    const p = this.pending.get(nonce);
    this.pending.delete(nonce);
    return Promise.resolve(p?.userId === userId && p && p.expiresAt > now ? p : null);
  }
}

export function fixedClock(ms = 1_700_000_000_000): Clock & { advance(by: number): void } {
  let t = ms;
  return { now: () => new Date(t), nowMs: () => t, advance: (by) => (t += by) };
}

interface Call {
  url: string;
  init: RequestInit;
  /** `init.body` as text; every body this codebase sends is a string. */
  body: string;
}

/** Scripted fetch: each handler gets the call and returns a Response; calls are recorded. */
export function scriptedFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fn = (input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: input instanceof Request ? input.url : String(input), init, body: typeof init.body === "string" ? init.body : "" };
    calls.push(call);
    return Promise.resolve(handler(call));
  };
  return Object.assign(fn, { calls });
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });


export class MemorySubmissionRepository implements ChallengeSubmissionRepository {
  readonly rows = new Map<string, SubmissionRecord>();
  private seq = 0;
  constructor(private readonly clock: Clock) {}

  createRunning(input: { userId: string; problemSlug: string; orgId: string; files: Record<string, string>; contestId?: string | null }) {
    // Mirrors the partial unique index: one running submission per user.
    if ([...this.rows.values()].some((r) => r.userId === input.userId && r.status === "running")) return Promise.resolve(null);
    const id = `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    const row: SubmissionRecord = { id, ...input, status: "running", deployId: null, result: null, createdAt: this.clock.now(), checkedAt: null, completedAt: null };
    this.rows.set(id, row);
    return Promise.resolve({ ...row });
  }
  setDeployId(id: string, deployId: string) {
    const r = this.rows.get(id);
    if (r) r.deployId = deployId;
    return Promise.resolve();
  }
  markChecked(id: string, at: Date) {
    const r = this.rows.get(id);
    if (r) r.checkedAt = at;
    return Promise.resolve();
  }
  complete(id: string, status: Exclude<SubmissionStatus, "running">, result: GradeResult, at: Date) {
    const r = this.rows.get(id);
    if (r?.status !== "running") return Promise.resolve(false);
    Object.assign(r, { status, result, completedAt: at });
    return Promise.resolve(true);
  }
  findById(id: string) {
    const r = this.rows.get(id);
    return Promise.resolve(r ? { ...r } : null);
  }
  listForProblem(userId: string, problemSlug: string, limit: number) {
    return Promise.resolve(
      [...this.rows.values()].filter((r) => r.userId === userId && r.problemSlug === problemSlug).reverse().slice(0, limit),
    );
  }
  firstSolves(since?: Date, userId?: string) {
    const first = new Map<string, { userId: string; slug: string; at: Date }>();
    for (const r of this.rows.values()) {
      if (r.status !== "accepted" || !r.completedAt || (since && r.completedAt < since) || (userId && r.userId !== userId)) continue;
      const key = `${r.userId}|${r.problemSlug}`;
      const prev = first.get(key);
      if (!prev || r.completedAt < prev.at) first.set(key, { userId: r.userId, slug: r.problemSlug, at: r.completedAt });
    }
    return Promise.resolve([...first.values()]);
  }
  dailyActivity(userId: string, since: Date) {
    const days = new Map<string, number>();
    for (const r of this.rows.values()) {
      if (r.userId !== userId || r.createdAt < since) continue;
      const d = r.createdAt.toISOString().slice(0, 10);
      days.set(d, (days.get(d) ?? 0) + 1);
    }
    return Promise.resolve([...days].sort().map(([day, count]) => ({ day, count })));
  }

  acceptedFiles(problemSlug: string) {
    return Promise.resolve([...this.rows.values()].filter((r) => r.problemSlug === problemSlug && r.status === "accepted").map((r) => ({ userId: r.userId, files: r.files })));
  }
  progress(userId: string) {
    const out = new Map<string, "solved" | "attempted">();
    for (const r of this.rows.values()) {
      if (r.userId !== userId) continue;
      if (r.status === "accepted") out.set(r.problemSlug, "solved");
      else if (!out.has(r.problemSlug)) out.set(r.problemSlug, "attempted");
    }
    return Promise.resolve(out);
  }
}

/** In-memory purchases and equipped items. */
export class MemoryStore implements StoreRepository {
  rows: { userId: string; itemId: string; price: number; day?: string }[] = [];
  owned(userId: string) {
    return Promise.resolve(this.rows.filter((r) => r.userId === userId).map((r) => r.itemId));
  }
  freezeDays(userId: string) {
    return Promise.resolve(this.rows.filter((r) => r.userId === userId && r.itemId.startsWith("streak-freeze-")).map((r) => r.day ?? "1970-01-01"));
  }
  spent(userId: string) {
    return Promise.resolve(this.rows.filter((r) => r.userId === userId).reduce((n, r) => n + r.price, 0));
  }
  async purchase(userId: string, itemId: string, price: number, earned: number): Promise<PurchaseOutcome> {
    if ((await this.owned(userId)).includes(itemId)) return "owned";
    if (earned - (await this.spent(userId)) < price) return "insufficient";
    this.rows.push({ userId, itemId, price });
    return "bought";
  }
  worn = new Map<string, Record<string, string>>();
  equipped(userIds: string[]) {
    return Promise.resolve(new Map([...this.worn].filter(([u]) => userIds.includes(u))));
  }
  equip(userId: string, slot: string, itemId: string) {
    this.worn.set(userId, { ...(this.worn.get(userId) ?? {}), [slot]: itemId });
    return Promise.resolve();
  }
  unequip(userId: string, slot: string, itemId: string) {
    const mine = this.worn.get(userId);
    if (mine?.[slot] === itemId) this.worn.set(userId, Object.fromEntries(Object.entries(mine).filter(([s]) => s !== slot)));
    return Promise.resolve();
  }
  ownerCounts() {
    const out = new Map<string, number>();
    for (const r of this.rows) out.set(r.itemId, (out.get(r.itemId) ?? 0) + 1);
    return Promise.resolve(out);
  }
}
