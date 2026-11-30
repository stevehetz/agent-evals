import { test } from "node:test";
import assert from "node:assert/strict";
import { JUDGES } from "../lib/judges.mjs";
import {
  case_id,
  case_outcomes,
  case_refs,
  case_row,
  case_totals,
  checks_passed,
  compare_labels,
  default_labels,
  is_baseline,
  kind_of,
  parse_marker,
  pick_cases,
  replay_candidates,
  replay_fields,
  replay_issue,
  replay_labels,
  replay_marker,
  replay_prs,
  size_of,
  strip_marker,
} from "../lib/replay.mjs";
import { replay_result_id } from "../lib/judges.mjs";
import { markers_of } from "../lib/collect.mjs";

const MARKED = "replay-v1:stevehetzl/agent-console#45";

test("parse_marker reads the runner's marker line back (#106)", () => {
  const c = {
    case_id: MARKED,
    repo: "stevehetzl/agent-console",
    issue: 45,
    title: "Add a thing",
    body: "Do it.\n\n**Done when**\n- [ ] it's done\n",
    base_sha: "a".repeat(40),
  };
  const { body } = replay_issue(c, "base-1.2");
  assert.equal(body.trimEnd().split("\n").pop(), `\`${replay_marker("base-1.2", MARKED)}\``);
  assert.deepEqual(parse_marker(body), { label: "base-1.2", case_id: MARKED });
  assert.equal(strip_marker(body), "Do it.\n\n**Done when**\n- [ ] it's done");
  // bare, with CRLF, the last one wins
  assert.deepEqual(parse_marker(`x\r\nreplay:a:one\r\n  replay:b:two  \r\n`), {
    label: "b",
    case_id: "two",
  });
  // not a marker: inside a sentence, no case, a bad label, nothing
  assert.equal(parse_marker("see replay:a:b here"), null);
  assert.equal(parse_marker("replay:label:"), null);
  assert.equal(parse_marker("replay:-x:case"), null);
  assert.equal(parse_marker(null), null);
  assert.equal(strip_marker("no marker\n"), "no marker");
});

test("markers_of maps the sandbox's issues to their markers, PRs left out", () => {
  const markers = markers_of([
    { number: 3, body: `Body\n\n\`replay:base:${MARKED}\`` },
    { number: 4, body: "no marker" },
    { number: 5, body: null },
    { number: 6, body: `\`replay:base:${MARKED}\``, pull_request: {} },
  ]);
  assert.deepEqual([...markers], [[3, { label: "base", case_id: MARKED }]]);
});

test("replay_fields gives a run or work item its label and case, by issue or PR", () => {
  const markers = new Map([[3, { label: "base", case_id: MARKED }]]);
  const want = { replay_label: "base", case_id: MARKED };
  assert.deepEqual(replay_fields({ issue: 3, pr: 8 }, markers), want);
  assert.deepEqual(replay_fields({ issue: null, pr: 8 }, markers, new Map([[8, 3]])), want);
  assert.deepEqual(replay_fields({ issue: 4, pr: null }, markers), {});
  assert.deepEqual(replay_fields({ issue: null, pr: null }, markers), {});
});

test("checks_passed is the first finished CI run after the PR opened", () => {
  const run = (created_at, conclusion, status = "completed") => ({ created_at, conclusion, status });
  const opened = "2026-11-30T10:00:00Z";
  assert.equal(checks_passed([], opened), null);
  assert.equal(
    checks_passed(
      [
        run("2026-11-30T09:00:00Z", "failure"), // before the PR
        run("2026-11-30T10:05:00Z", "success"),
        run("2026-11-30T10:01:00Z", "cancelled"), // passed over
        run("2026-11-30T10:02:00Z", null, "in_progress"),
      ],
      opened,
    ),
    1,
  );
  assert.equal(
    checks_passed([run("2026-11-30T10:01:00Z", "failure"), run("2026-11-30T10:09:00Z", "success")], opened),
    0,
  );
});

test("case_totals sums turns and duration over the runs that have them", () => {
  assert.deepEqual(
    case_totals([
      { num_turns: 10, duration_ms: 60_000 },
      { num_turns: "5", duration_ms: null },
      { num_turns: "", duration_ms: 1_000 },
    ]),
    { num_turns: 15, duration_ms: 61_000 },
  );
  assert.deepEqual(case_totals([]), { num_turns: null, duration_ms: null });
});

test("case_outcomes groups the replay project's rows by label, for compare_labels", () => {
  const w = (pr, label, id, extra = {}) => ({
    project: "replay",
    pr,
    replay_label: label,
    case_id: id,
    checks: 1,
    cost_usd: 1.5,
    num_turns: 20,
    duration_ms: 600_000,
    ...extra,
  });
  const r = (label, id, judge, passed, version = 1) => ({
    result_id: replay_result_id(label, id, { judge, version }),
    replay_label: label,
    case_id: id,
    judge,
    judge_version: version,
    passed,
  });
  const out = case_outcomes(
    [
      w(1, "a", "c1"),
      w(2, "b", "c1", { checks: 0, cost_usd: "2" }),
      w(3, "b", "c1", { checks: "", cost_usd: null }), // newer PR for the same case wins
      { pr: 4, outcome: "merged" }, // no marker
    ],
    [r("a", "c1", "scope", 1), r("a", "c1", "quality", 0), r("a", "c1", "quality", 1, 0), r("b", "c1", "scope", null)],
  );
  assert.deepEqual(Object.keys(out).sort(), ["a", "b"]);
  assert.deepEqual(out.a, [
    {
      case_id: "c1",
      judges: { scope: 1, done_when: null, quality: 0 },
      checks: 1,
      cost_usd: 1.5,
      duration_ms: 600_000,
      num_turns: 20,
    },
  ]);
  assert.deepEqual([out.b[0].checks, out.b[0].cost_usd, out.b[0].judges.scope], [null, null, null]);
  const cmp = compare_labels(out.a, out.b);
  assert.equal(cmp.cases.length, 1);
});

const PROJECT = "agent-console";
const REPO = "stevehetzl/agent-console";

const item = (pr, extra = {}) => ({
  project: PROJECT,
  issue: pr - 100,
  pr,
  outcome: "merged",
  merged_at: `2026-11-${String(pr - 100).padStart(2, "0")}T12:00:00.000Z`,
  lines_changed: 40,
  escaped: 0,
  ...extra,
});

const pass_all = (pr, passed = 1, extra = {}) =>
  JUDGES.map((j) => ({
    project: PROJECT,
    pr,
    judge: j.judge,
    judge_version: j.version,
    passed,
    ...extra,
  }));

const issue = (number, labels = ["enhancement"]) => ({
  number,
  title: `Issue ${number}`,
  body: `Body of ${number}`,
  labels,
});

test("kind_of and size_of", () => {
  assert.equal(kind_of(["bug", "agent"]), "bug");
  assert.equal(kind_of(["documentation"]), "docs");
  assert.equal(kind_of(["enhancement"]), "feature");
  assert.equal(kind_of(), "feature");
  assert.equal(size_of(50), "s");
  assert.equal(size_of(51), "m");
  assert.equal(size_of(300), "m");
  assert.equal(size_of(301), "l");
  assert.equal(size_of(null), null);
});

test("replay_candidates keeps merged, unescaped PRs that passed every judge", () => {
  const items = [
    item(101),
    item(102, { escaped: 1 }), // escaped
    item(103), // a judge failed
    item(104, { escaped: null }), // escape not decided yet
    item(105, { outcome: "closed" }), // not merged
    item(106, { project: "invokedb" }), // another project
    item(107), // in the escapes list
    item(108), // only an old version of a judge passed
    item(109, { lines_changed: 500 }), // no issue text
  ];
  const results = [
    ...pass_all(101),
    ...pass_all(102),
    ...pass_all(103).map((r, i) => (i === 1 ? { ...r, passed: 0 } : r)),
    ...pass_all(104),
    ...pass_all(105),
    ...pass_all(106, 1, { project: "invokedb" }),
    ...pass_all(107),
    ...pass_all(108).map((r, i) =>
      i === 0 ? { ...r, judge_version: r.judge_version - 1 } : r,
    ),
    ...pass_all(109),
  ];
  const issues = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
    issue(n, n === 1 ? ["bug"] : ["enhancement"]),
  );
  const got = replay_candidates(
    items,
    results,
    [
      { pr: 107, project: PROJECT },
      { pr: 101, project: "invokedb" },
    ],
    {
      repo: REPO,
      issues,
      prs: [{ number: 101, base_sha: "abc123" }],
    },
  );
  assert.deepEqual(got, [
    {
      project: PROJECT,
      repo: REPO,
      issue: 1,
      title: "Issue 1",
      body: "Body of 1",
      pr: 101,
      base_sha: "abc123",
      merged_at: "2026-11-01T12:00:00.000Z",
      lines_changed: 40,
      tags: { kind: "bug", size: "s" },
    },
  ]);
});

test("replay_candidates: base_sha null when unknown, newest first, numbers in the escapes list", () => {
  const items = [item(101), item(103), item(102)];
  const results = [...pass_all(101), ...pass_all(102), ...pass_all(103)];
  const got = replay_candidates(items, results, [102], {
    repo: REPO,
    issues: [issue(1), issue(2), issue(3)],
  });
  assert.deepEqual(
    got.map((c) => [c.pr, c.base_sha]),
    [
      [103, null],
      [101, null],
    ],
  );
});

const cand = (pr, kind, size, day) => ({
  project: PROJECT,
  repo: REPO,
  issue: pr,
  title: `#${pr}`,
  body: "",
  pr,
  base_sha: null,
  merged_at: `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`,
  lines_changed: null,
  tags: { kind, size },
});

test("pick_cases spreads over kinds and sizes and is stable", () => {
  const pool = [];
  let pr = 1;
  for (const kind of ["bug", "feature", "docs"]) {
    for (const size of ["s", "m", "l"]) {
      for (let d = 1; d <= 3; d++)
        pool.push(cand(pr++, kind, size, d + (pr % 5)));
    }
  }
  // Many more small features than anything else
  for (let d = 10; d < 25; d++) pool.push(cand(pr++, "feature", "s", d));

  const picked = pick_cases(pool, 10);
  assert.equal(picked.length, 10);
  const groups = new Set(picked.map((c) => `${c.tags.kind}/${c.tags.size}`));
  assert.equal(
    groups.size,
    9,
    "every kind × size group before a second from any",
  );

  // A short pick still covers each kind and each size
  const three = pick_cases(pool, 3);
  assert.deepEqual(
    new Set(three.map((c) => c.tags.kind)),
    new Set(["bug", "feature", "docs"]),
  );
  assert.deepEqual(
    new Set(three.map((c) => c.tags.size)),
    new Set(["s", "m", "l"]),
  );

  // Newest first within a group: the small feature is the newest one
  const fs = picked.find(
    (c) => c.tags.kind === "feature" && c.tags.size === "s",
  );
  assert.equal(fs.merged_at, "2026-11-24T00:00:00.000Z");

  // Same input in another order → same output
  const shuffled = [...pool].reverse();
  assert.deepEqual(pick_cases(shuffled, 10), picked);
  assert.deepEqual(pick_cases(pool, 10), picked);
});

test("pick_cases with fewer candidates than n takes them all", () => {
  const pool = [
    cand(1, "bug", "s", 1),
    cand(2, "bug", "s", 2),
    cand(3, "docs", null, 3),
  ];
  const picked = pick_cases(pool);
  assert.deepEqual(
    picked.map((c) => c.pr),
    [2, 3, 1],
  );
});

test("case_row makes the eval_cases row", () => {
  const c = {
    ...cand(42, "bug", "m", 5),
    issue: 7,
    title: "Fix it",
    body: "Steps",
    base_sha: "deadbeef",
  };
  const row = case_row(c, "replay");
  assert.equal(case_id(c), `replay-v1:${REPO}#7`);
  assert.deepEqual(row, {
    case_id: `replay-v1:${REPO}#7`,
    dataset: "replay",
    input: JSON.stringify({
      repo: REPO,
      issue: 7,
      title: "Fix it",
      body: "Steps",
      base_sha: "deadbeef",
    }),
    expected: JSON.stringify({ repo: REPO, pr: 42, base_sha: "deadbeef" }),
    tags: "kind:bug,size:m",
    project: PROJECT,
  });
});

test("case_row cuts a long body to fit 2,000 characters, with a marker", () => {
  for (const body of ["x".repeat(5000), '"\n'.repeat(3000), "é".repeat(4000)]) {
    const row = case_row({ ...cand(1, "feature", "l", 1), body }, "replay");
    assert.ok(row.input.length <= 2000, `input is ${row.input.length}`);
    assert.ok(row.input.length > 1900, "uses most of the cell");
    const input = JSON.parse(row.input);
    assert.match(input.body, /\[… body cut: \d+ characters omitted\]$/);
    const kept = input.body.replace(
      /\n\n\[… body cut: \d+ characters omitted\]$/,
      "",
    );
    assert.ok(body.startsWith(kept));
    assert.equal(
      Number(input.body.match(/(\d+) characters omitted/)[1]),
      body.length - kept.length,
    );
    for (const v of Object.values(row)) assert.ok(String(v).length <= 2000);
  }
  const short = case_row(
    { ...cand(1, "feature", "l", 1), body: "short" },
    "replay",
  );
  assert.equal(JSON.parse(short.input).body, "short");
});

const outcome = (case_id, judges, checks, cost, extra = {}) => ({
  case_id,
  judges,
  checks,
  cost_usd: cost,
  duration_ms: cost * 1000,
  num_turns: cost * 10,
  ...extra,
});
const all = (v) => ({ scope: v, done_when: v, quality: v });

test("compare_labels: rates, medians and a regression", () => {
  const a = [
    outcome("c1", all(1), 1, 1),
    outcome("c2", all(1), 1, 2),
    outcome("c3", { scope: 1, done_when: 0, quality: 1 }, 0, 3),
  ];
  const b = [
    outcome("c1", all(1), 1, 2),
    outcome("c2", { scope: 1, done_when: 0, quality: 1 }, 0, 4),
    outcome("c3", all(1), 1, 6),
  ];
  const got = compare_labels(a, b);
  assert.deepEqual(got.a, {
    cases: 3,
    judges: { scope: 1, done_when: 2 / 3, quality: 1 },
    checks: 2 / 3,
    median_cost_usd: 2,
    median_duration_ms: 2000,
    median_turns: 20,
  });
  assert.equal(got.b.median_cost_usd, 4);
  assert.equal(got.worse, 1);
  assert.deepEqual(
    got.cases.map((c) => [c.case_id, c.worse, c.lost]),
    [
      ["c1", false, []],
      ["c2", true, ["done_when", "checks"]],
      ["c3", false, []],
    ],
  );
  assert.equal(got.cases[1].a, a[1]);
  assert.equal(got.cases[1].b, b[1]);
});

test("compare_labels: a case missing from one label, and no-score values", () => {
  const a = [outcome("c1", all(1), 1, 1), outcome("c2", all(1), 1, 1)];
  const b = [
    outcome("c2", all(null), null, 1, { num_turns: null }),
    outcome("c3", all(0), 0, 1),
  ];
  const got = compare_labels(a, b);
  assert.deepEqual(
    got.cases.map((c) => [
      c.case_id,
      c.a?.case_id ?? null,
      c.b?.case_id ?? null,
      c.worse,
    ]),
    [
      ["c1", "c1", null, false],
      ["c2", "c2", "c2", false],
      ["c3", null, "c3", false],
    ],
  );
  assert.equal(got.worse, 0);
  assert.deepEqual(got.b.judges, { scope: 0, done_when: 0, quality: 0 });
  assert.equal(got.b.checks, 0);
  assert.equal(got.b.median_turns, 10);
  assert.deepEqual(compare_labels([], []).a.judges, {
    scope: null,
    done_when: null,
    quality: null,
  });
});

test("is_baseline knows a v1 label by its name (#107)", () => {
  assert.equal(is_baseline("v1"), true);
  assert.equal(is_baseline("v1-2026-12-01"), true);
  assert.equal(is_baseline("V1.2"), true);
  assert.equal(is_baseline("v10"), false);
  assert.equal(is_baseline("sonnet-try"), false);
  assert.equal(is_baseline(""), false);
});

const replay_item = (label, id, pr, opened = null) => ({
  replay_label: label,
  case_id: id,
  pr,
  pr_opened_at: opened,
});

test("replay_labels: newest first, with their cases", () => {
  const items = [
    replay_item("v1-a", "c1", 1, "2026-11-01T10:00:00.000Z"),
    replay_item("v1-a", "c2", 2, "2026-11-01T11:00:00.000Z"),
    replay_item("try", "c1", 3, "2026-11-03T10:00:00.000Z"),
    replay_item("v1-b", "c1", 4, "2026-11-02T10:00:00.000Z"),
    replay_item("v1-b", "c1", 5),
    { pr: 9, case_id: "c1" }, // no label: not a replay
  ];
  assert.deepEqual(replay_labels(items), [
    { label: "try", cases: 1, baseline: false },
    { label: "v1-b", cases: 1, baseline: true },
    { label: "v1-a", cases: 2, baseline: true },
  ]);
  assert.deepEqual(replay_labels([]), []);
});

test("default_labels: the newest against the last v1 baseline, or as asked", () => {
  const labels = [
    { label: "try", baseline: false },
    { label: "other", baseline: false },
    { label: "v1-b", baseline: true },
    { label: "v1-a", baseline: true },
  ];
  assert.deepEqual(default_labels(labels), { a: "v1-b", b: "try" });
  assert.deepEqual(default_labels(labels, { a: "v1-a", b: "other" }), {
    a: "v1-a",
    b: "other",
  });
  // an unknown label is ignored
  assert.deepEqual(default_labels(labels, { a: "nope", b: "nope" }), {
    a: "v1-b",
    b: "try",
  });
  // only a asked: b is the newest other
  assert.deepEqual(default_labels(labels, { a: "try" }), {
    a: "try",
    b: "other",
  });
  // the newest is a baseline: a is the baseline before it
  assert.deepEqual(default_labels(labels.slice(2)), { a: "v1-a", b: "v1-b" });
  // no baseline: the next newest
  assert.deepEqual(default_labels(labels.slice(0, 2)), { a: "other", b: "try" });
  assert.deepEqual(default_labels(labels.slice(0, 1)), { a: null, b: "try" });
  assert.deepEqual(default_labels([]), { a: null, b: null });
});

test("case_refs reads each case's reference PR and title", () => {
  const row = case_row(
    {
      project: "agent-console",
      repo: "stevehetzl/agent-console",
      issue: 45,
      title: "Create issues",
      body: "b",
      pr: 61,
      base_sha: "a".repeat(40),
      merged_at: null,
      lines_changed: 10,
      tags: { kind: "feature", size: "s" },
    },
    "replay-v1",
  );
  const refs = case_refs([
    row,
    { case_id: "bad", input: "{", expected: "nope" },
    {},
  ]);
  assert.deepEqual(refs.get(row.case_id), {
    repo: "stevehetzl/agent-console",
    pr: 61,
    issue: 45,
    title: "Create issues",
  });
  assert.deepEqual(refs.get("bad"), {
    repo: null,
    pr: null,
    issue: null,
    title: null,
  });
  assert.equal(refs.size, 2);
});

test("replay_prs: each label's newest PR per case", () => {
  const got = replay_prs([
    replay_item("a", "c1", 4),
    replay_item("a", "c1", 7),
    replay_item("a", "c1", 5),
    replay_item("b", "c1", 8),
    replay_item("b", "c2", null),
  ]);
  assert.deepEqual([...got.get("a")], [["c1", 7]]);
  assert.deepEqual([...got.get("b")], [["c1", 8]]);
});
