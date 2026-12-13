/**
 * Apex Challenge Arena: catalogue reads, submissions and grading.
 *
 * Grading is poll-driven: submit starts a check-only deploy and returns; each
 * time the client asks about a running submission we ask Salesforce (at most
 * once per CHECK_INTERVAL_MS). No in-memory job state, so a server restart
 * mid-grade loses nothing.
 */
import { AppError, BadRequestError, ConflictError, NotConfiguredError, NotFoundError, ValidationError } from "../../errors/AppError.ts";
import { logEvent, contextLogger } from "../../lib/logger.ts";
import type { ChallengeSubmissionRepository, SubmissionRecord } from "../../repositories/challengeSubmission.repository.ts";
import type { ApexFileType, Challenge, GradeResult, SubmissionStatus, Track } from "../../domain/challenge.ts";
import { DIFFICULTIES } from "../../domain/difficulty.ts";
import type { Clock } from "../../types/ports.ts";
import type { SalesforceConnectionService } from "../salesforce/connection.service.ts";
import { OrgNotConnectedError } from "../salesforce/connection.service.ts";
import type { SalesforceClient } from "../salesforce/salesforceClient.ts";
import type { ChallengeCatalog } from "./catalog.ts";
import { extensionFor } from "./catalog.ts";
import { buildDeployPackage, interpretDeployResult, isDeployDone } from "./grader.ts";
import { LwcCompileError, type LwcSource } from "../lwc/compiler.ts";
import type { SandboxResult } from "../lwc/lwcSandbox.ts";

export const CHECK_INTERVAL_MS = 2_000;
/** A deploy still running after this is abandoned (Salesforce queues can stall). */
export const GRADE_TIMEOUT_MS = 15 * 60_000;
export const MAX_FILE_CHARS = 50_000;
/** A submission with no deploy id after this never reached Salesforce. */
export const START_TIMEOUT_MS = 2 * 60_000;
/** The files an LWC submission may carry (any may be omitted). */
const LWC_FILES = ["html", "js", "css"];

export interface ChallengeSummary {
  slug: string;
  track: Track;
  title: string;
  difficulty: string;
  category: string;
  tags: string[];
  progress: "solved" | "attempted" | null;
  /** Written by a community Buddy (not one of the built-in problems). */
  community: boolean;
}

/** Everything a client may see about a problem. Hidden tests and reference are absent by construction. */
export interface ChallengeView {
  slug: string;
  track: Track;
  title: string;
  difficulty: string;
  category: string;
  tags: string[];
  statement: string;
  hintCount: number;
  hasEditorial: boolean;
  files: { name: string; type: ApexFileType | "lwc"; fileName: string; starter: string }[];
  /** LWC problems: compiled by POST /lwc/compile and tested in the browser. */
  lwc?: { component: string; tests: string };
  /** Flow problems: the flow to build in the learner's own org. */
  flow?: { apiName: string; kind: "record-triggered" | "autolaunched" };
  /** Community problems: credit to the Buddy who wrote it. */
  author?: { handle: string; displayName: string };
}

export interface SubmissionView {
  id: string;
  problemSlug: string;
  status: SubmissionStatus;
  createdAt: string;
  completedAt: string | null;
  files: Record<string, string>;
  result: GradeResult | null;
}

export interface SubmissionSummary {
  id: string;
  status: SubmissionStatus;
  createdAt: string;
  testsPassed: number | null;
  testsRun: number | null;
}

function errorResult(message: string): GradeResult {
  return { verdict: "error", testsRun: 0, testsPassed: 0, tests: [], compileErrors: [], coverage: [], message };
}

function toView(r: SubmissionRecord): SubmissionView {
  return {
    id: r.id,
    problemSlug: r.problemSlug,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
    files: r.files,
    result: r.result,
  };
}

/** What grading needs. Absent when the Salesforce app isn't configured: browsing still works. */
export interface GradingDeps {
  connections: SalesforceConnectionService;
  sf: SalesforceClient;
  apiVersion: string;
}

/** Finds the live contest a submission counts for (see ContestRepository). */
export interface ContestLookup {
  liveContestFor(userId: string, problemSlug: string, now: Date): Promise<string | null>;
}

export class ChallengeService {
  constructor(
    private readonly catalog: ChallengeCatalog,
    /** Absent without a database: browsing still works, submitting does not. */
    private readonly submissions: ChallengeSubmissionRepository | undefined,
    private readonly grading: GradingDeps | undefined,
    private readonly clock: Clock,
    private readonly contests?: ContestLookup,
  ) {}

  private get store(): ChallengeSubmissionRepository {
    if (!this.submissions) throw new NotConfiguredError("Submissions (database)");
    return this.submissions;
  }

  private requireGrading(): GradingDeps {
    if (!this.grading) throw new NotConfiguredError("Grading (Salesforce org connection)");
    return this.grading;
  }

  difficulties() {
    return DIFFICULTIES;
  }

  async list(userId: string | null, track?: Track): Promise<ChallengeSummary[]> {
    const progress = userId && this.submissions ? await this.submissions.progress(userId) : new Map<string, "solved" | "attempted">();
    return this.catalog
      .all()
      .filter((c) => track === undefined || c.track === track)
      .map((c) => ({
      slug: c.slug,
      track: c.track,
      title: c.title,
      difficulty: c.difficulty,
      category: c.category,
      tags: c.tags,
      progress: progress.get(c.slug) ?? null,
      community: c.authorId !== undefined,
    }));
  }

  private authorLookup: ((userId: string) => Promise<{ handle: string; displayName: string } | null>) | undefined;
  /** Wired after construction: profiles live in the community service. */
  setAuthorLookup(fn: (userId: string) => Promise<{ handle: string; displayName: string } | null>): void {
    this.authorLookup = fn;
  }

  /** Credit for a community problem, or null for a built-in one. */
  async author(slug: string): Promise<{ handle: string; displayName: string } | null> {
    const id = this.require(slug).authorId;
    return id && this.authorLookup ? this.authorLookup(id) : null;
  }

  get(slug: string): ChallengeView {
    const c = this.require(slug);
    return {
      slug: c.slug,
      track: c.track,
      title: c.title,
      difficulty: c.difficulty,
      category: c.category,
      tags: c.tags,
      statement: c.statement,
      hintCount: c.hints?.length ?? 0,
      hasEditorial: c.editorial !== undefined,
      files: c.lwc
        ? (["html", "js", "css"] as const).map((ext) => ({ name: ext, type: "lwc" as const, fileName: `${c.lwc?.component ?? ""}.${ext}`, starter: c.starter[ext] ?? "" }))
        : c.files.map((f) => ({ name: f.name, type: f.type, fileName: `${f.name}.${extensionFor(f.type)}`, starter: c.starter[f.name] ?? "" })),
      ...(c.flow ? { flow: c.flow } : {}),
      // Explicit fields: the lwc block also holds hidden tests.
      ...(c.lwc ? { lwc: { component: c.lwc.component, tests: c.lwc.tests } } : {}),
    };
  }

  async submit(userId: string, slug: string, files: Record<string, string>): Promise<SubmissionView> {
    const challenge = this.require(slug);
    if (challenge.lwc) throw new ValidationError("LWC problems are graded in our sandbox: use the LWC submit.");
    const { connections, sf, apiVersion } = this.requireGrading();
    this.checkFiles(challenge, files);

    const connection = await connections.status(userId);
    if (!connection) throw new OrgNotConnectedError();

    // A joined, live contest that includes this problem claims the submission.
    const contestId = (await this.contests?.liveContestFor(userId, slug, this.clock.now())) ?? null;
    const record = await this.store.createRunning({ userId, problemSlug: slug, orgId: connection.orgId, files, contestId });
    if (!record) throw new ConflictError("You already have a submission being graded. Wait for it to finish.");

    try {
      const zip = buildDeployPackage(challenge, files, apiVersion, this.catalog.soqlCompare);
      const deployId = await connections.withOrg(userId, (org) => sf.deployCheckOnly(org.instanceUrl, org.accessToken, zip, challenge.testClass.name));
      await this.store.setDeployId(record.id, deployId);
      logEvent("challenge.submitted", { slug, submissionId: record.id });
      return toView({ ...record, deployId });
    } catch (err) {
      const message = err instanceof AppError && err.expose ? err.message : "Could not start grading in your org.";
      await this.store.complete(record.id, "error", errorResult(message), this.clock.now());
      if (err instanceof OrgNotConnectedError) throw err;
      contextLogger().warn({ err, submissionId: record.id }, "deploy could not be started");
      return toView({ ...record, status: "error", result: errorResult(message), completedAt: this.clock.now() });
    }
  }

  private lwcGrader: { run(code: string, tests: string): Promise<SandboxResult>; compile(src: LwcSource): Promise<string> } | undefined;
  /** Wired when the sandbox image is configured (LWC_RUNNER_IMAGE). */
  setLwcGrader(grader: { run(code: string, tests: string): Promise<SandboxResult>; compile(src: LwcSource): Promise<string> }): void {
    this.lwcGrader = grader;
  }

  /**
   * LWC submit: compile on the server, run the HIDDEN tests in the sandbox
   * container, record the verdict like any other submission (so it scores,
   * counts for contests and the daily challenge). Synchronous: ~1.5 s.
   */
  async submitLwc(userId: string, slug: string, files: Record<string, string>): Promise<SubmissionView> {
    const challenge = this.require(slug);
    if (!challenge.lwc) throw new ValidationError("Only LWC problems are graded this way.");
    if (!this.lwcGrader) throw new BadRequestError("LWC grading is unavailable right now.");
    if (!this.store) throw new BadRequestError("Submissions need a database.");
    const { component, hiddenTests } = challenge.lwc;
    const unknown = Object.keys(files).filter((k) => !LWC_FILES.includes(k));
    if (unknown.length > 0) throw new ValidationError(`Submit only these files: ${LWC_FILES.join(", ")}.`);
    this.checkSizes(files);
    const contestId = (await this.contests?.liveContestFor(userId, slug, this.clock.now())) ?? null;
    const record = await this.store.createRunning({ userId, problemSlug: slug, orgId: "sandbox", files, contestId });
    if (!record) throw new ConflictError("You already have a submission being graded. Wait for it to finish.");

    let status: Exclude<SubmissionStatus, "running">;
    let result: GradeResult;
    try {
      let code: string;
      try {
        code = await this.lwcGrader.compile({ component, html: files.html ?? "", js: files.js ?? "", css: files.css ?? "" });
      } catch (err) {
        if (!(err instanceof LwcCompileError)) throw err;
        status = "compile_error";
        result = { ...errorResult("Your component did not compile."), verdict: "compile_error", compileErrors: [{ file: null, line: null, column: null, message: err.message }] };
        await this.store.complete(record.id, status, result, this.clock.now());
        return toView({ ...record, status, result, completedAt: this.clock.now() });
      }
      const run = await this.lwcGrader.run(code, hiddenTests);
      if (run.error !== undefined || !run.tests) {
        status = "wrong_answer";
        result = { ...errorResult(run.error ?? "Your component failed."), verdict: "wrong_answer" };
      } else {
        const passed = run.tests.filter((t) => t.passed).length;
        status = passed === run.tests.length && passed > 0 ? "accepted" : "wrong_answer";
        result = {
          verdict: status,
          testsRun: run.tests.length,
          testsPassed: passed,
          tests: run.tests.map((t) => ({ method: t.name, passed: t.passed, message: t.message, stackTrace: null, timeMs: null })),
          compileErrors: [],
          coverage: [],
          message: null,
        };
      }
    } catch (err) {
      contextLogger().warn({ err, submissionId: record.id }, "lwc grading failed");
      status = "error";
      result = errorResult("LWC grading failed. Try again.");
    }
    await this.store.complete(record.id, status, result, this.clock.now());
    logEvent("challenge.submitted", { slug, submissionId: record.id });
    return toView({ ...record, status, result, completedAt: this.clock.now() });
  }

  /** The submission, advanced by one status check if it is still running. */
  async view(userId: string, id: string): Promise<SubmissionView> {
    const record = await this.store.findById(id);
    // Someone else's submission is reported as absent, not forbidden: don't confirm it exists.
    if (record?.userId !== userId) throw new NotFoundError("Submission not found.");
    if (record.status !== "running" || !this.grading) return toView(record);
    return toView(await this.advance(record, this.grading));
  }

  async history(userId: string, slug: string): Promise<SubmissionSummary[]> {
    this.require(slug);
    const rows = await this.store.listForProblem(userId, slug, 20);
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      testsPassed: r.result?.testsPassed ?? null,
      testsRun: r.result?.testsRun ?? null,
    }));
  }

  private async advance(record: SubmissionRecord, { connections, sf }: GradingDeps): Promise<SubmissionRecord> {
    const now = this.clock.now();
    const finish = async (status: Exclude<SubmissionStatus, "running">, result: GradeResult): Promise<SubmissionRecord> => {
      await this.store.complete(record.id, status, result, now);
      // Re-read: a concurrent poll may have completed it first, and its result wins.
      return (await this.store.findById(record.id)) ?? record;
    };

    if (now.getTime() - record.createdAt.getTime() > GRADE_TIMEOUT_MS) {
      return finish("error", errorResult("Grading timed out in your org. Try submitting again."));
    }
    if (!record.deployId) {
      // The deploy call takes about a second. Much longer means the process died
      // mid-submit; without this the user stays blocked until GRADE_TIMEOUT_MS.
      if (now.getTime() - record.createdAt.getTime() > START_TIMEOUT_MS) {
        return finish("error", errorResult("Grading never started. Submit again."));
      }
      return record;
    }
    if (record.checkedAt && now.getTime() - record.checkedAt.getTime() < CHECK_INTERVAL_MS) return record;

    const challenge = this.catalog.get(record.problemSlug);
    if (!challenge) return finish("error", errorResult("This problem no longer exists."));

    await this.store.markChecked(record.id, now);
    let raw: Record<string, unknown>;
    try {
      raw = await connections.withOrg(record.userId, async (org) => {
        if (org.orgId !== record.orgId) throw new OrgChangedError();
        return sf.checkDeployStatus(org.instanceUrl, org.accessToken, record.deployId ?? "");
      });
    } catch (err) {
      if (err instanceof OrgChangedError || err instanceof OrgNotConnectedError) {
        return finish("error", errorResult("Your connected org changed while this was grading. Submit again."));
      }
      // Transient: report still-running and let the next poll retry.
      contextLogger().warn({ err, submissionId: record.id }, "deploy status check failed");
      return record;
    }

    if (!isDeployDone(raw)) return { ...record, checkedAt: now };
    const result = interpretDeployResult(challenge, raw);
    logEvent("challenge.graded", { slug: challenge.slug, submissionId: record.id, verdict: result.verdict });
    return finish(result.verdict, result);
  }

  private require(slug: string): Challenge {
    const c = this.catalog.get(slug);
    if (!c) throw new NotFoundError("Challenge not found.");
    return c;
  }

  /** Exactly the problem's files, each within size. */
  private checkFiles(challenge: Challenge, files: Record<string, string>): void {
    const expected = challenge.files.map((f) => f.name).sort();
    const got = Object.keys(files).sort();
    if (expected.length !== got.length || expected.some((n, i) => n !== got[i])) {
      throw new ValidationError(`Submit exactly these files: ${expected.join(", ")}.`);
    }
    this.checkSizes(files);
  }

  private checkSizes(files: Record<string, string>): void {
    for (const [name, src] of Object.entries(files)) {
      if (src.length > MAX_FILE_CHARS) throw new ValidationError(`${name} is longer than ${MAX_FILE_CHARS} characters.`);
    }
  }
}

class OrgChangedError extends Error {}
