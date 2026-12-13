/**
 * Profiles and the leaderboard. Scores count each problem once, on its first
 * accepted submission, and only on tracks the server grades itself
 * (SCORED_TRACKS) — see ADR-013.
 */
import { randomBytes } from "node:crypto";
import { ConflictError, NotConfiguredError, NotFoundError, ValidationError } from "../../errors/AppError.ts";
import { SCORED_TRACKS, type Track } from "../../domain/challenge.ts";
import { DIFFICULTIES, type Difficulty } from "../../domain/difficulty.ts";
import { achievements, streaks, type Achievement } from "../../domain/achievements.ts";
import { EMPTY_ABOUT, type AboutRecord, type AboutRepository } from "../../repositories/about.repository.ts";
import { PointsService } from "../points/points.service.ts";
import { rankFor, type RankView } from "../../domain/ranks.ts";
import { ratingTier, type RatingPoint, type RatingTierId } from "../../domain/rating.ts";
import type { ChallengeSubmissionRepository } from "../../repositories/challengeSubmission.repository.ts";
import type { ProfileRecord, ProfileRepository } from "../../repositories/profile.repository.ts";
import type { Clock } from "../../types/ports.ts";
import type { ChallengeCatalog } from "../challenges/catalog.ts";
import type { IdentityLookup } from "../identity/clerkIdentity.ts";

export const HANDLE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,29}$/;
/** Paths a handle could be confused with, or that would read as official. */
const RESERVED = new Set(["admin", "administrator", "sfcode", "support", "moderator", "staff", "system", "me", "settings", "api", "null", "undefined"]);
const LEADERBOARD_TTL_MS = 30_000;
const ACTIVITY_DAYS = 365;

/** Equipped cosmetic style tokens per slot, e.g. { frame: "gold" }. */
export type Cosmetics = Record<string, string>;

export interface CosmeticsSource {
  cosmetics(userIds: string[]): Promise<Map<string, Cosmetics>>;
}

/** Profile data owned by other services; wired after construction (they depend on this one). */
export interface ProfileExtras {
  coins(userId: string): Promise<number>;
  contestHistory(userId: string): Promise<ContestResult[]>;
  roadmapProgress(userId: string): Promise<{ title: string; done: number; total: number } | null>;
  /** Live community problems this user wrote. */
  contributions(userId: string): Promise<number>;
  /** Contest rating history, oldest first. */
  ratingHistory(userId: string): Promise<RatingPoint[]>;
  /** The purchase day (YYYY-MM-DD) of each Streak Freeze bought. */
  streakFreezes(userId: string): Promise<string[]>;
  /** Certification readiness for exams the user has practised. */
  certReadiness?(userId: string): Promise<CertReadiness[]>;
}

export interface CertReadiness {
  exam: string;
  title: string;
  /** 0-100, the same number the learner sees on Certification Prep. */
  readiness: number;
  /** Distinct questions answered, out of the bank. */
  answered: number;
  total: number;
}

export interface ContestResult {
  slug: string;
  title: string;
  endsAt: string;
  rank: number;
  entrants: number;
  score: number;
}

export interface SiteStats {
  problems: number;
  communityProblems: number;
  learners: number;
  /** First solves (learner × problem) in the last 7 days. */
  solvesThisWeek: number;
}

export interface ProfileStats {
  /** Streak Freezes owned and not yet used by the current streak. */
  freezesLeft: number;
  streak: number;
  longestStreak: number;
  coins: number | null;
  contests: number;
  bestPlacement: number | null;
  activeDays: number;
  /** Community problems they wrote that are live. */
  contributions: number;
}

export interface ProfileView {
  /** Contest rating (Elo-style), null before the first rated contest. */
  rating: { current: number; peak: number; tier: { id: RatingTierId; title: string }; history: RatingPoint[] } | null;
  /** Rank-from-points with progress to the next one. */
  tier: RankView;
  cosmetics: Cosmetics;
  about: AboutRecord;
  stats: ProfileStats;
  achievements: Achievement[];
  contests: ContestResult[];
  roadmap: { title: string; done: number; total: number } | null;
  certifications: CertReadiness[];
  handle: string;
  displayName: string;
  imageUrl: string | null;
  joined: string;
  score: number;
  solved: number;
  rank: number | null;
  byTrack: { track: Track; solved: number; total: number }[];
  byDifficulty: { difficulty: Difficulty; solved: number; total: number }[];
  activity: { day: string; count: number }[];
  recent: { slug: string; title: string; track: Track; difficulty: Difficulty; at: string }[];
}

export interface LeaderboardRow {
  /** Rank-from-points (Novice … Legend); `rank` is the board position. */
  tier: { id: RankView["id"]; title: string };
  cosmetics: Cosmetics;
  rank: number;
  handle: string;
  displayName: string;
  imageUrl: string | null;
  score: number;
  solved: number;
}

export type LeaderboardWindow = "all" | "30d" | "7d";
const WINDOW_DAYS: Record<LeaderboardWindow, number | null> = { all: null, "30d": 30, "7d": 7 };

export class CommunityService {
  private cached = new Map<string, { at: number; rows: LeaderboardRow[] }>();
  /** Set after construction: the store depends on contests, which depend on this. */
  private cosmeticsSource: CosmeticsSource | undefined;

  setCosmeticsSource(source: CosmeticsSource): void {
    this.cosmeticsSource = source;
  }

  private extras: ProfileExtras | undefined;
  setExtras(extras: ProfileExtras): void {
    this.extras = extras;
  }

  async updateAbout(userId: string, input: Omit<AboutRecord, "country"> & { country?: string | null | undefined }): Promise<ProfileView> {
    if (!this.about) throw new NotConfiguredError("Profile details");
    const p = await this.ensureProfile(userId);
    const country = input.country === undefined ? ((await this.about.get(userId))?.country ?? null) : input.country;
    const about: AboutRecord = { ...input, country };
    // Empty links are stored as null so the profile shows nothing rather than a dead link.
    await this.about.save(userId, { ...about, bio: about.bio.trim(), company: about.company.trim(), location: about.location.trim(), trailheadUrl: about.trailheadUrl || null, linkedinUrl: about.linkedinUrl || null, githubUrl: about.githubUrl || null, certifications: [...new Set(about.certifications)] });
    return this.view(p);
  }

  private async cosmeticsOf(userIds: string[]): Promise<Map<string, Cosmetics>> {
    return this.cosmeticsSource ? this.cosmeticsSource.cosmetics(userIds) : new Map();
  }

  constructor(
    private readonly catalog: ChallengeCatalog,
    private readonly submissions: ChallengeSubmissionRepository,
    private readonly profiles: ProfileRepository,
    private readonly identity: IdentityLookup | undefined,
    private readonly clock: Clock,
    private readonly about?: AboutRepository,
    private readonly points: PointsService = new PointsService(undefined, undefined),
  ) {}

  /** The caller's profile, created on first use from their public Clerk identity. */
  async ensureProfile(userId: string): Promise<ProfileRecord> {
    const existing = await this.profiles.findByUser(userId);
    if (existing) return existing;
    const id = (await this.identity?.lookup(userId)) ?? { username: null, displayName: null, imageUrl: null };
    const base = id.username && HANDLE.test(id.username) && !RESERVED.has(id.username.toLowerCase()) ? id.username : null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const handle = attempt === 0 && base ? base : `${base ?? "learner"}-${randomBytes(3).toString("hex")}`;
      const created = await this.profiles.create({ userId, handle, displayName: id.displayName ?? handle, imageUrl: id.imageUrl });
      if (created) break;
    }
    const profile = await this.profiles.findByUser(userId);
    if (!profile) throw new Error("could not create a profile");
    return profile;
  }

  async updateProfile(userId: string, changes: { handle?: string; displayName?: string }): Promise<ProfileView> {
    await this.ensureProfile(userId);
    if (changes.handle !== undefined && (!HANDLE.test(changes.handle) || RESERVED.has(changes.handle.toLowerCase()))) {
      throw new ValidationError("Handles are 3–30 letters, digits, - or _, starting with a letter or digit, and some names are reserved.");
    }
    if (changes.displayName?.trim().length === 0) throw new ValidationError("Display name can't be empty.");
    const ok = await this.profiles.update(userId, { ...changes, ...(changes.displayName ? { displayName: changes.displayName.trim() } : {}) });
    if (!ok) throw new ConflictError("That handle is taken.");
    this.cached.clear();
    const p = await this.profiles.findByUser(userId);
    if (!p) throw new NotFoundError("Profile not found.");
    return this.view(p);
  }

  async me(userId: string): Promise<ProfileView> {
    return this.view(await this.ensureProfile(userId));
  }

  async byHandle(handle: string): Promise<ProfileView> {
    const p = await this.profiles.findByHandle(handle);
    if (!p) throw new NotFoundError("No learner with that handle.");
    return this.view(p);
  }

  private statsCache: { at: number; value: SiteStats } | null = null;

  /** Public headline numbers for the landing page; cached for a minute. */
  async stats(): Promise<SiteStats> {
    const now = this.clock.nowMs();
    if (this.statsCache && now - this.statsCache.at < 60_000) return this.statsCache.value;
    const all = this.catalog.all();
    const value: SiteStats = {
      problems: all.length,
      communityProblems: all.filter((c) => c.authorId !== undefined).length,
      learners: await this.profiles.count(),
      solvesThisWeek: (await this.submissions.firstSolves(new Date(now - 7 * 86_400_000))).length,
    };
    this.statsCache = { at: now, value };
    return value;
  }

  /** How many Streak Freezes have been spent on missed days (for the store's "available" count). */
  async freezesUsed(userId: string): Promise<number> {
    const since = new Date(this.clock.nowMs() - ACTIVITY_DAYS * 86_400_000);
    const days = (await this.submissions.dailyActivity(userId, since)).filter((d) => d.count > 0).map((d) => d.day);
    const owned = this.extras ? await this.extras.streakFreezes(userId) : [];
    return streaks(days, this.clock.now().toISOString().slice(0, 10), owned).freezesUsed;
  }

  /** Cheap "how am I doing" for the level-up toast: points and rank only. */
  async myTier(userId: string): Promise<RankView> {
    const table = await this.points.table();
    const points = (await this.submissions.firstSolves(undefined, userId)).reduce((sum, s) => {
      const c = this.catalog.get(s.slug);
      return c && SCORED_TRACKS.includes(c.track) ? sum + table.points(c.track, c.difficulty) : sum;
    }, 0);
    return rankFor(points);
  }

  /** Points and solves per learner: the numbers every board is built from. */
  async totals(window: LeaderboardWindow, track?: Track): Promise<Map<string, { score: number; solved: number; last: number }>> {
    const days = WINDOW_DAYS[window];
    const since = days === null ? undefined : new Date(this.clock.nowMs() - days * 86_400_000);
    const table = await this.points.table();
    const totals = new Map<string, { score: number; solved: number; last: number }>();
    for (const s of await this.submissions.firstSolves(since)) {
      const c = this.catalog.get(s.slug);
      if (!c || !SCORED_TRACKS.includes(c.track) || (track && c.track !== track)) continue;
      const t = totals.get(s.userId) ?? { score: 0, solved: 0, last: 0 };
      t.score += table.points(c.track, c.difficulty);
      t.solved += 1;
      t.last = Math.max(t.last, s.at.getTime());
      totals.set(s.userId, t);
    }
    return totals;
  }

  /** Countries ranked by their learners' total points (learners who set a country on their profile). */
  async countryBoard(window: LeaderboardWindow = "all"): Promise<{ rank: number; country: string; learners: number; score: number; solved: number; top: { handle: string; displayName: string; score: number } }[]> {
    if (!this.about) return [];
    const [countries, totals] = await Promise.all([this.about.countries(), this.totals(window)]);
    const groups = new Map<string, { learners: number; score: number; solved: number; top: { userId: string; score: number } }>();
    for (const [userId, t] of totals) {
      const country = countries.get(userId);
      if (!country) continue;
      const g = groups.get(country) ?? { learners: 0, score: 0, solved: 0, top: { userId, score: -1 } };
      g.learners++;
      g.score += t.score;
      g.solved += t.solved;
      if (t.score > g.top.score) g.top = { userId, score: t.score };
      groups.set(country, g);
    }
    const profiles = new Map((await this.profiles.findByUsers([...groups.values()].map((g) => g.top.userId))).map((p) => [p.userId, p]));
    return [...groups]
      .sort((a, b) => b[1].score - a[1].score || b[1].learners - a[1].learners)
      .map(([country, g], i) => {
        const p = profiles.get(g.top.userId);
        return { rank: i + 1, country, learners: g.learners, score: g.score, solved: g.solved, top: { handle: p?.handle ?? "", displayName: p?.displayName ?? "", score: g.top.score } };
      });
  }

  /**
   * `track` narrows the board to one track's solves; `country` to learners who
   * chose that country on their profile. Omitted, everyone and every scored track count.
   */
  async leaderboard(window: LeaderboardWindow, limit = 100, track?: Track, country?: string): Promise<LeaderboardRow[]> {
    const now = this.clock.nowMs();
    const key = `${window}:${track ?? "*"}:${country ?? "*"}`;
    const hit = this.cached.get(key);
    if (hit !== undefined && now - hit.at < LEADERBOARD_TTL_MS) return hit.rows.slice(0, limit);

    const totals = await this.totals(window, track);
    if (country) {
      const countries = this.about ? await this.about.countries() : new Map<string, string>();
      for (const userId of [...totals.keys()]) if (countries.get(userId) !== country) totals.delete(userId);
    }
    const profiles = new Map((await this.profiles.findByUsers([...totals.keys()])).map((p) => [p.userId, p]));
    // Higher score first; on a tie, whoever reached it earlier.
    const ordered = [...totals]
      .flatMap(([userId, t]) => {
        const p = profiles.get(userId);
        return p ? [{ p, t }] : [];
      })
      .sort((a, b) => b.t.score - a.t.score || a.t.last - b.t.last);
    const looks = await this.cosmeticsOf(ordered.map(({ p }) => p.userId));
    const rows = ordered.map(({ p, t }, i) => ({ rank: i + 1, handle: p.handle, displayName: p.displayName, imageUrl: p.imageUrl, score: t.score, solved: t.solved, cosmetics: looks.get(p.userId) ?? {}, tier: { id: rankFor(t.score).id, title: rankFor(t.score).title } }));
    this.cached.set(key, { at: now, rows });
    return rows.slice(0, limit);
  }

  private async view(p: ProfileRecord): Promise<ProfileView> {
    const scored = this.catalog.all().filter((c) => SCORED_TRACKS.includes(c.track));
    const mine = await this.submissions.firstSolves(undefined, p.userId);
    const solvedSlugs = new Set(mine.map((s) => s.slug));
    const solvedScored = scored.filter((c) => solvedSlugs.has(c.slug));
    const board = await this.leaderboard("all", Number.MAX_SAFE_INTEGER);
    const since = new Date(this.clock.nowMs() - ACTIVITY_DAYS * 86_400_000);
    const activity = await this.submissions.dailyActivity(p.userId, since);
    const freezes = this.extras ? await this.extras.streakFreezes(p.userId) : [];
    const streak = streaks(activity.filter((d) => d.count > 0).map((d) => d.day), this.clock.now().toISOString().slice(0, 10), freezes);
    const [coins, contests, roadmap, about, contributions, ratingHistory, certifications] = await Promise.all([
      this.extras ? this.extras.coins(p.userId) : Promise.resolve(null),
      this.extras ? this.extras.contestHistory(p.userId) : Promise.resolve([]),
      this.extras ? this.extras.roadmapProgress(p.userId) : Promise.resolve(null),
      this.about ? this.about.get(p.userId) : Promise.resolve(null),
      this.extras ? this.extras.contributions(p.userId) : Promise.resolve(0),
      this.extras ? this.extras.ratingHistory(p.userId) : Promise.resolve([]),
      this.extras?.certReadiness ? this.extras.certReadiness(p.userId) : Promise.resolve([]),
    ]);
    const bestPlacement = contests.length ? Math.min(...contests.map((c) => c.rank)) : null;
    const table = await this.points.table();
    const score = solvedScored.reduce((sum, c) => sum + table.points(c.track, c.difficulty), 0);

    const lastRating = ratingHistory.at(-1);
    return {
      rating: lastRating ? { current: lastRating.rating, tier: ratingTier(lastRating.rating), peak: Math.max(...ratingHistory.map((r) => r.rating)), history: ratingHistory } : null,
      tier: rankFor(score),
      about: about ?? EMPTY_ABOUT,
      stats: { freezesLeft: freezes.length - streak.freezesUsed, streak: streak.current, longestStreak: streak.longest, coins, contests: contests.length, bestPlacement, activeDays: activity.filter((d) => d.count > 0).length, contributions },
      achievements: achievements({
        solved: solvedScored.map((c) => ({ slug: c.slug, track: c.track, difficulty: c.difficulty, category: c.category })),
        score,
        longestStreak: streak.longest,
        contestsEntered: contests.length,
        bestPlacement,
        roadmapPct: roadmap && roadmap.total > 0 ? (100 * roadmap.done) / roadmap.total : null,
        contributions,
      }),
      contests: contests.slice(0, 10),
      roadmap,
      certifications,
      cosmetics: (await this.cosmeticsOf([p.userId])).get(p.userId) ?? {},
      handle: p.handle,
      displayName: p.displayName,
      imageUrl: p.imageUrl,
      joined: p.createdAt.toISOString(),
      score,
      solved: solvedScored.length,
      rank: board.find((r) => r.handle === p.handle)?.rank ?? null,
      byTrack: SCORED_TRACKS.map((track) => ({
        track,
        solved: solvedScored.filter((c) => c.track === track).length,
        total: scored.filter((c) => c.track === track).length,
      })),
      byDifficulty: DIFFICULTIES.map((d) => ({
        difficulty: d.id,
        solved: solvedScored.filter((c) => c.difficulty === d.id).length,
        total: scored.filter((c) => c.difficulty === d.id).length,
      })),
      activity,
      // Same rule as the score: only server-verified solves are shown as solved.
      recent: mine
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .flatMap((s) => {
          const c = this.catalog.get(s.slug);
          return c && SCORED_TRACKS.includes(c.track) ? [{ slug: c.slug, title: c.title, track: c.track, difficulty: c.difficulty, at: s.at.toISOString() }] : [];
        })
        .slice(0, 10),
    };
  }
}
