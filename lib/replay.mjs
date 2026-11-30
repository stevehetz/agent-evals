// The replay suite's rules (#86, #104): which past issues become replay cases, a varied pick of
// them, their `eval_cases` rows, and how two labels' (configurations') results compare. Pure: the
// runner, the scoring and the page pass the rows in; nothing here reads GitHub or InvokeDB.

import { parse_db_date } from "./dates.mjs";
import { is_decided } from "./escapes.mjs";
import { current_results } from "./eval-stats.mjs";
import { CELL_MAX, JUDGES } from "./judges.mjs";
import { median } from "./stats.mjs";

/** The dataset version in every case id: `replay-v1:<repo>#<issue>`. */
export const DATASET_VERSION = "replay-v1";

/** The project replayed first. */
export const DEFAULT_PROJECT = "agent-console";

/** Kinds, from the issue's labels. */
export const KINDS = ["bug", "feature", "docs"];

/** Sizes, from the PR's changed lines (additions + deletions): up to `max` lines. */
export const SIZES = [
  { size: "s", max: 50 },
  { size: "m", max: 300 },
  { size: "l", max: Infinity },
];

/**
 * @typedef {object} Candidate
 * @property {string} project
 * @property {string} repo `owner/name`
 * @property {number} issue
 * @property {string} title
 * @property {string} body
 * @property {number} pr the reference PR (the one that merged)
 * @property {string | null} base_sha the PR's base commit, or null if not known
 * @property {string | null} merged_at
 * @property {number | null} lines_changed
 * @property {{ kind: string, size: string | null }} tags
 */

/** An issue's kind from its labels: `bug`, `docs` (`documentation` or `docs`), else `feature`. */
export function kind_of(labels = []) {
  const names = labels.map((l) => String(l).toLowerCase());
  if (names.includes("bug")) return "bug";
  if (names.includes("documentation") || names.includes("docs")) return "docs";
  return "feature";
}

/** A PR's size from its changed lines, or null when they aren't known. */
export function size_of(lines_changed) {
  if (
    lines_changed === null ||
    lines_changed === undefined ||
    lines_changed === ""
  )
    return null;
  const n = Number(lines_changed);
  if (!Number.isFinite(n)) return null;
  return SIZES.find((s) => n <= s.max).size;
}

const by_number = (list) => {
  if (list instanceof Map) return list;
  return new Map((list || []).map((x) => [Number(x.number), x]));
};

/**
 * The past issues that qualify as replay cases, newest merge first: `work_items` rows of the
 * project whose agent PR merged, didn't escape (`escaped` decided and 0, and not in `escapes`),
 * and passed all three judges at their current versions.
 *
 * `work_items` hold no issue text, labels or base commit, so the caller passes them: `issues`
 * (`{ number, title, body, labels: string[] }`, by issue number) and `prs`
 * (`{ number, base_sha }`, by PR number), arrays or Maps. An item whose issue isn't in `issues`
 * is left out (a case needs its issue's text); a PR missing from `prs` has `base_sha` null.
 *
 * @param {Array<Record<string, any>>} work_items `work_items` rows
 * @param {Array<Record<string, any>>} eval_results `eval_results` rows (any project or version)
 * @param {Array<number | { pr: number, project?: string }>} escapes escaped PRs (numbers, or rows
 *   such as `escape_rate().escapes`; one naming another project is ignored)
 * @param {{ project?: string, repo: string, issues?: any, prs?: any, judges?: Array<Record<string, any>> }} opts
 * @returns {Candidate[]}
 */
export function replay_candidates(work_items, eval_results, escapes, opts) {
  const { project = DEFAULT_PROJECT, repo, judges = JUDGES } = opts;
  const issues = by_number(opts.issues);
  const prs = by_number(opts.prs);

  const escaped = new Set(
    (escapes || [])
      .filter(
        (e) => typeof e === "number" || !e.project || e.project === project,
      )
      .map((e) => Number(typeof e === "number" ? e : e.pr)),
  );

  // PR → judges it passed at their current version
  const passed = new Map();
  for (const r of current_results(
    eval_results.filter((r) => r.project === project),
    judges,
  )) {
    if (r.passed !== 1) continue;
    const pr = Number(r.pr);
    if (!passed.has(pr)) passed.set(pr, new Set());
    passed.get(pr).add(r.judge);
  }

  return work_items
    .filter((item) => item.project === project && item.outcome === "merged")
    .filter((item) => is_decided(item.escaped) && Number(item.escaped) === 0)
    .filter((item) => !escaped.has(Number(item.pr)))
    .filter((item) =>
      judges.every((j) => passed.get(Number(item.pr))?.has(j.judge)),
    )
    .filter((item) => is_decided(item.issue) && issues.has(Number(item.issue)))
    .map((item) => {
      const issue = issues.get(Number(item.issue));
      const pr = prs.get(Number(item.pr));
      return {
        project,
        repo,
        issue: Number(item.issue),
        title: issue.title ?? "",
        body: issue.body ?? "",
        pr: Number(item.pr),
        base_sha: pr?.base_sha ?? null,
        merged_at: item.merged_at ?? null,
        lines_changed: is_decided(item.lines_changed)
          ? Number(item.lines_changed)
          : null,
        tags: {
          kind: kind_of(issue.labels),
          size: size_of(item.lines_changed),
        },
      };
    })
    .sort(newest_first);
}

function newest_first(a, b) {
  const at = (x) => parse_db_date(x.merged_at);
  const ma = at(a);
  const mb = at(b);
  const fa = Number.isFinite(ma);
  const fb = Number.isFinite(mb);
  if (fa && fb && ma !== mb) return mb - ma;
  if (fa !== fb) return fa ? -1 : 1;
  return b.pr - a.pr;
}

// The groups in an order where every run of three covers each kind and each size once, so even a
// short pick is spread over both
const GROUP_ORDER = [0, 1, 2].flatMap((shift) =>
  KINDS.map((kind, k) => `${kind}/${SIZES[(k + shift) % SIZES.length].size}`),
);

/**
 * A varied set of `n` candidates: grouped by kind and size, newest first within a group, then
 * taken one per group in turn (`GROUP_ORDER`, then unknown sizes), so the set spreads across
 * kinds and sizes before it takes a second from any group. Deterministic: the same candidates
 * (in any order) give the same cases, in the same order.
 *
 * @param {Candidate[]} candidates
 * @param {number} [n]
 * @returns {Candidate[]}
 */
export function pick_cases(candidates, n = 10) {
  const groups = new Map();
  for (const c of [...candidates].sort(newest_first)) {
    const key = `${c.tags.kind}/${c.tags.size ?? "?"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const order = [
    ...GROUP_ORDER.filter((k) => groups.has(k)),
    ...[...groups.keys()].filter((k) => !GROUP_ORDER.includes(k)).sort(),
  ];
  const queues = order.map((k) => [...groups.get(k)]);

  const picked = [];
  while (picked.length < n && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (picked.length >= n) break;
      const next = q.shift();
      if (next) picked.push(next);
    }
  }
  return picked;
}

/** A case's id: `replay-v1:<repo>#<issue>`. */
export function case_id(candidate) {
  return `${DATASET_VERSION}:${candidate.repo}#${candidate.issue}`;
}

/** The marker that ends a body cut to fit a cell. */
export const cut_marker = (omitted) =>
  `\n\n[… body cut: ${omitted} characters omitted]`;

/**
 * The `eval_cases` row for a candidate. `input` (JSON: repo, issue, title, body, base_sha) is
 * what the replay starts from; `expected` (JSON: repo, pr, base_sha) is the reference PR;
 * `tags` is `kind:<kind>,size:<size>`. A body too long for InvokeDB's 2,000-character cell is
 * cut, ending with `cut_marker`, so `input` stays within `CELL_MAX`.
 *
 * @param {Candidate} candidate
 * @param {string} dataset
 * @param {number} [max] the cell limit
 */
export function case_row(candidate, dataset, max = CELL_MAX) {
  const input_of = (body) =>
    JSON.stringify({
      repo: candidate.repo,
      issue: candidate.issue,
      title: candidate.title,
      body,
      base_sha: candidate.base_sha,
    });
  const body = candidate.body ?? "";
  let input = input_of(body);
  if (input.length > max) {
    // JSON escapes some characters, so find the longest prefix whose row fits
    let lo = 0;
    let hi = body.length;
    const fits = (len) =>
      input_of(body.slice(0, len) + cut_marker(body.length - len)).length <=
      max;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(mid)) lo = mid;
      else hi = mid - 1;
    }
    input = input_of(body.slice(0, lo) + cut_marker(body.length - lo));
  }
  return {
    case_id: case_id(candidate),
    dataset,
    input,
    expected: JSON.stringify({
      repo: candidate.repo,
      pr: candidate.pr,
      base_sha: candidate.base_sha,
    }),
    tags: `kind:${candidate.tags.kind},size:${candidate.tags.size ?? "unknown"}`,
    project: candidate.project,
  };
}

/**
 * @typedef {object} ReplayOutcome One case replayed under one label
 * @property {string} case_id
 * @property {Record<string, 0 | 1 | null>} [judges] each judge's `passed` (null: no score)
 * @property {0 | 1 | null} [checks] lint, typecheck, tests and build passed (1) or not (0)
 * @property {number | null} [cost_usd]
 * @property {number | null} [duration_ms]
 * @property {number | null} [num_turns]
 */

const is_set = (v) => v === 0 || v === 1;

const rate = (values) => {
  const set = values.filter(is_set);
  return set.length ? set.filter((v) => v === 1).length / set.length : null;
};

function summary(results, judges) {
  return {
    cases: results.length,
    judges: Object.fromEntries(
      judges.map((j) => [
        j.judge,
        rate(results.map((r) => r.judges?.[j.judge])),
      ]),
    ),
    checks: rate(results.map((r) => r.checks)),
    median_cost_usd: median(results.map((r) => r.cost_usd)),
    median_duration_ms: median(results.map((r) => r.duration_ms)),
    median_turns: median(results.map((r) => r.num_turns)),
  };
}

/**
 * Compares two labels' replay outcomes (A the baseline, B the candidate): for each, every
 * judge's pass rate, the checks' pass rate and the median cost, duration and turns (rates and
 * medians over the outcomes that have them; null when none do); and per case (every case id in
 * either, sorted), the two outcomes side by side (`a` or `b` null when that label lacks the
 * case), with `worse: true` where B lost a pass A had (a judge, or the checks) and `lost` naming
 * them. A case missing from B isn't counted as worse: there's nothing to compare.
 *
 * @param {ReplayOutcome[]} results_a
 * @param {ReplayOutcome[]} results_b
 * @param {{ judges?: Array<Record<string, any>> }} [opts]
 */
export function compare_labels(results_a, results_b, { judges = JUDGES } = {}) {
  const a_by = new Map(results_a.map((r) => [r.case_id, r]));
  const b_by = new Map(results_b.map((r) => [r.case_id, r]));
  const ids = [...new Set([...a_by.keys(), ...b_by.keys()])].sort();

  const cases = ids.map((id) => {
    const a = a_by.get(id) ?? null;
    const b = b_by.get(id) ?? null;
    const lost = [];
    if (a && b) {
      for (const j of judges) {
        if (a.judges?.[j.judge] === 1 && b.judges?.[j.judge] === 0)
          lost.push(j.judge);
      }
      if (a.checks === 1 && b.checks === 0) lost.push("checks");
    }
    return { case_id: id, a, b, worse: lost.length > 0, lost };
  });

  return {
    a: summary(results_a, judges),
    b: summary(results_b, judges),
    cases,
    worse: cases.filter((c) => c.worse).length,
  };
}
