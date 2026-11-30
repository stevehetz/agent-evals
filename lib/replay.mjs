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

// ---- The runner's rules (#105): `scripts/replay.mjs` replays each case in the sandbox ----

/** Where cases are replayed (private: the owner's `gh` reaches it, agents don't). */
export const SANDBOX_REPO = "stevehetzl/pipeline-sandbox";

/** The reusable workflows' repo, whose ref a replay tries. */
export const PIPELINE_REPO = "stevehetzl/agent-pipeline";

export const REPLAY_USAGE = `usage: npm run replay -- --dataset <name> --label <name> --ref <agent-pipeline ref>
                       [--model <id>] [--case <case id>] [--timeout <minutes>] [--dry-run]

  --dataset  the eval_cases dataset, e.g. ${DATASET_VERSION}
  --label    names this configuration: branches replay/<label>/<case>, the issues' marker
  --ref      the agent-pipeline ref the sandbox's callers use instead of @v1
  --model    the model input, set where the reusable workflow at --ref takes one
  --case     one case only (its case_id)
  --timeout  minutes to wait per case for implement and review (default 60)
  --dry-run  print every step and do nothing`;

const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,99}$/;

/** Why a ref isn't a branch, tag or commit name a replay accepts, or null when it is. */
export function ref_error(ref) {
  if (typeof ref !== "string" || !ref)
    return "--ref needs an agent-pipeline ref";
  if (
    !/^[A-Za-z0-9._/-]+$/.test(ref) ||
    ref.includes("..") ||
    ref.includes("//") ||
    ref.startsWith("/") ||
    ref.startsWith("-") ||
    ref.endsWith("/") ||
    ref.endsWith(".lock")
  )
    return `--ref ${JSON.stringify(ref)} isn't a branch, tag or commit name`;
  return null;
}

/**
 * The runner's options from its arguments, or the same with `error`.
 * @param {string[]} argv
 */
export function parse_replay_args(argv) {
  const o = {
    dataset: /** @type {string | null} */ (null),
    label: /** @type {string | null} */ (null),
    ref: /** @type {string | null} */ (null),
    model: /** @type {string | null} */ (null),
    case: /** @type {string | null} */ (null),
    timeout_min: 60,
    dry_run: false,
    help: false,
  };
  /** @type {Record<string, string>} */
  const takes = {
    "--dataset": "dataset",
    "--label": "label",
    "--ref": "ref",
    "--model": "model",
    "--case": "case",
    "--timeout": "timeout",
  };
  const fail = (/** @type {string} */ msg) => ({
    ...o,
    error: `${msg}\n${REPLAY_USAGE}`,
  });
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dry_run = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      const key = takes[name];
      if (!key) return fail(`unknown option ${a}`);
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "" || (eq < 0 && v.startsWith("--")))
        return fail(`${name} needs a value`);
      if (key === "timeout") {
        const n = Number(v);
        if (!(n > 0 && n <= 24 * 60))
          return fail("--timeout takes minutes, 1 to 1440");
        o.timeout_min = n;
      } else /** @type {Record<string, any>} */ (o)[key] = v;
    }
  }
  if (o.help) return o;
  if (!o.dataset) return fail("--dataset is required");
  if (!o.label) return fail("--label is required");
  if (!LABEL_RE.test(o.label))
    return fail("--label takes letters, digits, '.', '_' and '-', up to 40");
  const bad_ref = ref_error(o.ref);
  if (bad_ref) return fail(bad_ref);
  if (o.model !== null && !MODEL_RE.test(o.model))
    return fail(`--model ${JSON.stringify(o.model)} isn't a model id`);
  return o;
}

/**
 * A case id as a branch segment: the dataset prefix dropped, and anything but letters, digits,
 * '.', '_' and '-' made '-': `replay-v1:stevehetzl/agent-console#45` →
 * `stevehetzl-agent-console-45`.
 * @param {string} id
 */
export function case_slug(id) {
  return String(id)
    .replace(/^[^:]*:/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "")
    .replace(/\.lock$/, "-lock");
}

/**
 * The sandbox branch a case is replayed on: `replay/<label>/<case slug>`.
 * @param {string} label
 * @param {string} id
 */
export function replay_branch(label, id) {
  return `replay/${label}/${case_slug(id)}`;
}

/**
 * The marker line on a replayed case's issue: `replay:<label>:<case id>`.
 * @param {string} label
 * @param {string} id
 */
export function replay_marker(label, id) {
  return `replay:${label}:${id}`;
}

const MARKER_RE =
  /^\s*`?replay:([A-Za-z0-9][A-Za-z0-9._-]{0,39}):([^\s`]+)`?\s*$/;

/**
 * The label and case id of a replayed case's issue, from its marker line (`replay_marker`, in a
 * code span or bare); the last one wins. Null when the body has none.
 * @param {string | null | undefined} body
 * @returns {{ label: string, case_id: string } | null}
 */
export function parse_marker(body) {
  let found = null;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = line.match(MARKER_RE);
    if (m) found = { label: m[1], case_id: m[2] };
  }
  return found;
}

/**
 * An issue's body without its marker lines, as the case's issue read before the replay: what
 * the judges see.
 * @param {string | null | undefined} body
 */
export function strip_marker(body) {
  return String(body ?? "")
    .split(/\r?\n/)
    .filter((line) => !MARKER_RE.test(line))
    .join("\n")
    .trimEnd();
}

/**
 * The replay columns of a sandbox `runs` or `work_items` row: its issue's marker as
 * `{ replay_label, case_id }`, or `{}` when the issue (or the PR's issue) has no marker.
 * @param {{ issue?: number | null, pr?: number | null }} row
 * @param {Map<number, { label: string, case_id: string }>} markers issue number → marker
 * @param {Map<number, number>} [issue_by_pr] for a row that names only its PR
 */
export function replay_fields(row, markers, issue_by_pr = new Map()) {
  const issue =
    row.issue ?? (row.pr ? issue_by_pr.get(Number(row.pr)) : null) ?? null;
  const m = issue ? markers.get(Number(issue)) : null;
  return m ? { replay_label: m.label, case_id: m.case_id } : {};
}

/**
 * Whether a replay PR's checks passed: the first CI run on its branch after it opened that
 * finished with a verdict (`success` → 1; `failure`, `timed_out` or `startup_failure` → 0;
 * a cancelled or skipped run is passed over). Null before there's one.
 * @param {Array<{ status?: string, conclusion?: string | null, created_at: string }>} ci_runs
 * @param {string} opened_at
 * @returns {0 | 1 | null}
 */
export function checks_passed(ci_runs, opened_at) {
  const opened = Date.parse(opened_at) - 60_000; // clock skew, as lib/signal.mjs
  const verdict = { success: 1, failure: 0, timed_out: 0, startup_failure: 0 };
  const done = (ci_runs || [])
    .filter(
      (r) =>
        r.status === "completed" &&
        Date.parse(r.created_at) >= opened &&
        r.conclusion in verdict,
    )
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  return done.length
    ? /** @type {0 | 1} */ (
        verdict[/** @type {keyof typeof verdict} */ (done[0].conclusion)]
      )
    : null;
}

/**
 * A case's totals over its runs: turns and duration summed over the runs that have them (null
 * when none do).
 * @param {Array<{ num_turns?: any, duration_ms?: any }>} runs
 */
export function case_totals(runs) {
  const sum = (/** @type {string} */ key) => {
    const values = runs
      .map((r) => /** @type {any} */ (r)[key])
      .filter((v) => v !== null && v !== undefined && v !== "")
      .map(Number)
      .filter(Number.isFinite);
    return values.length ? values.reduce((s, v) => s + v, 0) : null;
  };
  return { num_turns: sum("num_turns"), duration_ms: sum("duration_ms") };
}

/**
 * Each replayed case's outcome under each label, for `compare_labels`: the replay project's
 * `work_items` (one per case's PR, with `replay_label`, `case_id`, `checks`, `cost_usd`,
 * `num_turns`, `duration_ms`) and its `eval_results` at the judges' current versions. A case
 * replayed twice under one label (it shouldn't be) keeps its newest PR.
 * @param {Array<Record<string, any>>} work_items
 * @param {Array<Record<string, any>>} eval_results
 * @param {{ judges?: Array<Record<string, any>> }} [opts]
 * @returns {Record<string, ReplayOutcome[]>} label → outcomes
 */
export function case_outcomes(work_items, eval_results, { judges = JUDGES } = {}) {
  const key = (/** @type {any} */ label, /** @type {any} */ id) =>
    `${label}\n${id}`;
  const verdicts = new Map();
  for (const r of current_results(eval_results, judges)) {
    if (!r.replay_label || !r.case_id) continue;
    const k = key(r.replay_label, r.case_id);
    if (!verdicts.has(k)) verdicts.set(k, {});
    verdicts.get(k)[r.judge] = is_set(r.passed) ? r.passed : null;
  }
  const num = (/** @type {any} */ v) =>
    v === null || v === undefined || v === "" || !Number.isFinite(Number(v))
      ? null
      : Number(v);
  const newest = new Map();
  for (const w of work_items) {
    if (!w.replay_label || !w.case_id) continue;
    const k = key(w.replay_label, w.case_id);
    const had = newest.get(k);
    if (!had || Number(w.pr) > Number(had.pr)) newest.set(k, w);
  }
  /** @type {Record<string, ReplayOutcome[]>} */
  const out = {};
  for (const [k, w] of [...newest].sort(([a], [b]) => (a < b ? -1 : 1))) {
    (out[w.replay_label] ??= []).push({
      case_id: w.case_id,
      judges: Object.fromEntries(
        judges.map((j) => [j.judge, verdicts.get(k)?.[j.judge] ?? null]),
      ),
      checks: is_set(num(w.checks)) ? /** @type {0 | 1} */ (num(w.checks)) : null,
      cost_usd: num(w.cost_usd),
      duration_ms: num(w.duration_ms),
      num_turns: num(w.num_turns),
    });
  }
  return out;
}

// ---- The comparison page's rules (#107): `/evals/replay` ----

/**
 * Whether a label is a baseline: a replay of the pipeline as released, named `v1` or starting
 * `v1` and a separator (`v1-2026-12-01`, `v1.2`). The rows don't keep the runner's `--ref`, so a
 * baseline is known by its name.
 * @param {string} label
 */
export function is_baseline(label) {
  return /^v1(?:[._-]|$)/i.test(String(label ?? ""));
}

/**
 * The labels replayed, newest first: by the newest PR any of its cases opened (`pr_opened_at`,
 * then the PR number), each with how many cases it has. From the replay project's `work_items`.
 * @param {Array<Record<string, any>>} work_items
 * @returns {Array<{ label: string, cases: number, baseline: boolean }>}
 */
export function replay_labels(work_items) {
  /** @type {Map<string, { cases: Set<string>, at: number, pr: number }>} */
  const by = new Map();
  for (const w of work_items) {
    if (!w.replay_label || !w.case_id) continue;
    const had = by.get(w.replay_label) ?? { cases: new Set(), at: -Infinity, pr: 0 };
    had.cases.add(w.case_id);
    const at = parse_db_date(w.pr_opened_at);
    if (Number.isFinite(at) && at > had.at) had.at = at;
    if (Number(w.pr) > had.pr) had.pr = Number(w.pr);
    by.set(w.replay_label, had);
  }
  return [...by]
    .sort(
      ([la, a], [lb, b]) =>
        (a.at === b.at ? 0 : b.at > a.at ? 1 : -1) ||
        b.pr - a.pr ||
        (la < lb ? -1 : la > lb ? 1 : 0),
    )
    .map(([label, x]) => ({
      label,
      cases: x.cases.size,
      baseline: is_baseline(label),
    }));
}

/**
 * The two labels the page compares: `a` the baseline, `b` the candidate. Asked-for labels that
 * exist win; otherwise `b` is the newest label and `a` the newest baseline other than `b`
 * (`is_baseline`), else the newest other label. Null where there's none (one label: `a` null).
 * @param {Array<{ label: string, baseline: boolean }>} labels newest first (`replay_labels`)
 * @param {{ a?: string | null, b?: string | null }} [asked]
 * @returns {{ a: string | null, b: string | null }}
 */
export function default_labels(labels, asked = {}) {
  const known = (/** @type {any} */ l) =>
    typeof l === "string" && labels.some((x) => x.label === l) ? l : null;
  const b = known(asked.b) ?? labels.find((x) => x.label !== known(asked.a))?.label ?? null;
  const a =
    known(asked.a) ??
    labels.find((x) => x.baseline && x.label !== b)?.label ??
    labels.find((x) => x.label !== b)?.label ??
    null;
  return { a, b };
}

/**
 * Each case's reference PR and title, from its `eval_cases` row (the JSON `expected` and
 * `input` `case_row` writes): case id → `{ repo, pr, title, issue }` (null where unreadable).
 * @param {Array<Record<string, any>>} rows
 * @returns {Map<string, { repo: string | null, pr: number | null, issue: number | null, title: string | null }>}
 */
export function case_refs(rows) {
  const json = (/** @type {any} */ s) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  const out = new Map();
  for (const row of rows) {
    if (!row.case_id) continue;
    const expected = json(row.expected);
    const input = json(row.input);
    const pr = Number(expected.pr);
    const issue = Number(input.issue);
    const repo = String(expected.repo ?? input.repo ?? "");
    out.set(String(row.case_id), {
      repo: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : null,
      pr: Number.isInteger(pr) && pr > 0 ? pr : null,
      issue: Number.isInteger(issue) && issue > 0 ? issue : null,
      title: typeof input.title === "string" && input.title ? input.title : null,
    });
  }
  return out;
}

/**
 * Each label's replay PR per case (in `SANDBOX_REPO`): label → case id → PR number, the newest
 * where a case was replayed twice, as `case_outcomes` keeps.
 * @param {Array<Record<string, any>>} work_items
 * @returns {Map<string, Map<string, number>>}
 */
export function replay_prs(work_items) {
  const out = new Map();
  for (const w of work_items) {
    const pr = Number(w.pr);
    if (!w.replay_label || !w.case_id || !(pr > 0)) continue;
    if (!out.has(w.replay_label)) out.set(w.replay_label, new Map());
    const m = out.get(w.replay_label);
    if ((m.get(w.case_id) ?? 0) < pr) m.set(w.case_id, pr);
  }
  return out;
}

/**
 * @typedef {object} ReplayCase
 * @property {string} case_id
 * @property {string} repo the source repo
 * @property {number} issue the source issue
 * @property {string} title
 * @property {string} body
 * @property {string} base_sha
 */

/**
 * A case's replay input from its `eval_cases` row (the JSON `input` `case_row` writes), or
 * `{ case_id, error }` when it can't be replayed.
 * @param {Record<string, any>} row
 * @returns {ReplayCase | { case_id: string, error: string }}
 */
export function read_case(row) {
  const case_id = String(row.case_id ?? "");
  let input;
  try {
    input = JSON.parse(row.input);
  } catch {
    return { case_id, error: "its input isn't JSON" };
  }
  const repo = String(input?.repo ?? "");
  const issue = Number(input?.issue);
  const base_sha = String(input?.base_sha ?? "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
    return { case_id, error: "no source repo" };
  if (repo.toLowerCase() === SANDBOX_REPO)
    return { case_id, error: "its source is the sandbox" };
  if (!Number.isInteger(issue) || issue < 1)
    return { case_id, error: "no issue number" };
  // the full sha: GitHub fetches a commit by its whole id only
  if (!/^[0-9a-f]{40}$/i.test(base_sha))
    return { case_id, error: "no base commit" };
  return {
    case_id,
    repo,
    issue,
    title: String(input.title ?? ""),
    body: String(input.body ?? ""),
    base_sha,
  };
}

/**
 * The issue a case opens in the sandbox: its title, and its body ending with the marker line.
 * The marker is a code span, so the case id's `owner/name#N` doesn't link to (and leave a
 * mention on) the source issue.
 * @param {ReplayCase} c
 * @param {string} label
 */
export function replay_issue(c, label) {
  const body = c.body.trimEnd();
  return {
    title: c.title || `Replay ${c.case_id}`,
    body: `${body}${body ? "\n\n" : ""}\`${replay_marker(label, c.case_id)}\``,
  };
}

/**
 * The fresh commit's message; no `owner/name#N`, so it doesn't mention the source issue.
 * @param {ReplayCase} c
 * @param {string} label
 */
export function replay_commit_message(c, label) {
  return (
    `Replay ${label}: ${c.repo} issue ${c.issue} at ${c.base_sha.slice(0, 12)}\n\n` +
    "The source tree at its base commit, without its workflows and .env files, with the " +
    "sandbox's workflows (their agent-pipeline callers on the candidate ref). No history."
  );
}

/**
 * The source tree's paths a replay leaves out: its workflows (the sandbox's own run instead)
 * and every `.env*` file.
 * @param {string[]} paths
 */
export function dropped_paths(paths) {
  return paths.filter((p) => {
    const base = p.split("/").pop() ?? "";
    return p.startsWith(".github/workflows/") || base.startsWith(".env");
  });
}

const indent_of = (/** @type {string} */ line) =>
  (line.match(/^ */) ?? [""])[0].length;
const is_blank = (/** @type {string} */ line) => /^\s*(#.*)?$/.test(line);
const INPUTS_RE = /^\s*inputs:\s*(#.*)?$/;

/**
 * Whether a reusable workflow's `on: workflow_call: inputs:` declares `name` (read line by line,
 * enough for a workflow's block style).
 * @param {string} text
 * @param {string} name
 */
export function declares_input(text, name) {
  const lines = String(text).split("\n");
  const at = lines.findIndex((l) => /^\s*workflow_call:\s*(#.*)?$/.test(l));
  if (at < 0) return false;
  const call_indent = indent_of(lines[at]);
  let inputs_indent = -1;
  let key_indent = -1;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i];
    if (is_blank(line)) continue;
    const ind = indent_of(line);
    if (ind <= call_indent) return false;
    if (inputs_indent >= 0 && ind <= inputs_indent) {
      inputs_indent = -1;
      key_indent = -1;
    }
    if (inputs_indent < 0) {
      if (INPUTS_RE.test(line)) inputs_indent = ind;
      continue;
    }
    if (key_indent < 0) key_indent = ind;
    if (ind === key_indent) {
      const m = line.match(/^\s*["']?([A-Za-z0-9_-]+)["']?\s*:/);
      if (m && m[1] === name) return true;
    }
  }
  return false;
}

const USES_RE =
  /^(\s*)(-\s+)?uses:\s*(["']?)stevehetzl\/agent-pipeline\/([^@\s"']+)@([^\s"'#]+)\3(\s+#.*)?\s*$/;

/**
 * @typedef {object} CallerChange
 * @property {string} path the reusable workflow (or action) in agent-pipeline
 * @property {string} from its ref before
 * @property {string} to the candidate ref
 * @property {'replaced' | 'added' | 'not taken' | 'unchanged' | null} model what happened to the
 *   job's `model:` input (null: no `--model`, or a step's action)
 */

/**
 * A caller workflow with every `stevehetzl/agent-pipeline/...@<ref>` on the candidate `ref`
 * and, given a `model`, each calling job's `model:` input set (replaced, or added under its
 * `with:`) where `takes_model(path)` says that reusable workflow declares one. Line by line:
 * the rest of the file is kept as it was.
 *
 * @param {string} text
 * @param {{ ref: string, model?: string | null, takes_model?: (path: string) => boolean }} opts
 * @returns {{ text: string, callers: CallerChange[] }}
 */
export function rewrite_callers(
  text,
  { ref, model = null, takes_model = () => false },
) {
  const lines = String(text).split("\n");
  /** @type {string[]} */
  const out = [];
  /** @type {CallerChange[]} */
  const callers = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(USES_RE);
    if (!m) {
      out.push(lines[i]);
      continue;
    }
    const [, ind, dash = "", q, path, from, comment = ""] = m;
    out.push(
      `${ind}${dash}uses: ${q}${PIPELINE_REPO}/${path}@${ref}${q}${comment}`,
    );
    /** @type {CallerChange} */
    const caller = { path, from, to: ref, model: null };
    callers.push(caller);
    if (model === null || dash) continue; // a step's action takes no job inputs
    if (!takes_model(path)) {
      caller.model = "not taken";
      continue;
    }
    // The job's other keys sit at the indent of `uses:`: find where it ends and its `with:`
    const k = ind.length;
    let end = i + 1;
    let with_at = -1;
    for (; end < lines.length; end++) {
      if (is_blank(lines[end])) continue;
      const li = indent_of(lines[end]);
      if (li < k) break;
      if (li === k && /^\s*with:/.test(lines[end])) with_at = end;
    }
    while (end > i + 1 && is_blank(lines[end - 1])) end--;
    const value = `'${model}'`;
    if (with_at < 0) {
      out.push(
        ...lines.slice(i + 1, end),
        `${ind}with:`,
        `${ind}  model: ${value}`,
      );
      caller.model = "added";
      i = end - 1;
      continue;
    }
    if (!/^\s*with:\s*(#.*)?$/.test(lines[with_at])) {
      caller.model = "unchanged"; // an inline `with: {...}` is left alone
      continue;
    }
    let child = -1;
    let model_at = -1;
    for (let j = with_at + 1; j < end; j++) {
      if (is_blank(lines[j])) continue;
      const li = indent_of(lines[j]);
      if (li <= k) break;
      if (child < 0) child = li;
      if (li === child && /^\s*model\s*:/.test(lines[j])) model_at = j;
    }
    const line = `${" ".repeat(child < 0 ? k + 2 : child)}model: ${value}`;
    if (model_at < 0) {
      out.push(
        ...lines.slice(i + 1, with_at + 1),
        line,
        ...lines.slice(with_at + 1, end),
      );
      caller.model = "added";
    } else {
      out.push(
        ...lines.slice(i + 1, model_at),
        line,
        ...lines.slice(model_at + 1, end),
      );
      caller.model = "replaced";
    }
    i = end - 1;
  }
  return { text: out.join("\n"), callers };
}

/**
 * The PR an implement run opened for a sandbox issue: the newest whose body closes it.
 * @param {Array<{ number: number, body?: string | null }>} prs
 * @param {number} issue
 */
export function pr_for_issue(prs, issue) {
  const re = new RegExp(
    `\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${Number(issue)}(?!\\d)`,
    "i",
  );
  return (
    [...prs]
      .sort((a, b) => b.number - a.number)
      .find((p) => re.test(p.body ?? "")) ?? null
  );
}

/**
 * The review's verdict from a PR's labels: `review-changes`, `review-ok`, or null.
 * @param {Array<string | { name: string }>} [labels]
 */
export function review_verdict(labels = []) {
  const names = labels.map((l) => (typeof l === "string" ? l : l?.name));
  if (names.includes("review-changes")) return "review-changes";
  if (names.includes("review-ok")) return "review-ok";
  return null;
}

/**
 * The line a replayed case prints.
 * @param {{ case_id: string, issue?: number | null, implement?: string | null, pr?: number | null, review?: string | null, minutes?: number | null, error?: string | null, skipped?: string | null }} r
 */
export function case_line(r) {
  if (r.error) return `${r.case_id}  failed: ${r.error}`;
  if (r.skipped) return `${r.case_id}  skipped: ${r.skipped}`;
  const parts = [r.case_id];
  if (r.issue) parts.push(`issue #${r.issue}`);
  parts.push(`implement ${r.implement ?? "?"}`);
  parts.push(r.pr ? `PR #${r.pr}` : "no PR");
  if (r.pr) parts.push(`review ${r.review ?? "?"}`);
  if (typeof r.minutes === "number" && Number.isFinite(r.minutes))
    parts.push(`${Math.round(r.minutes)} min`);
  return parts.join("  ");
}
