import { test } from "node:test";
import assert from "node:assert/strict";
import {
  case_line,
  case_slug,
  declares_input,
  dropped_paths,
  parse_replay_args,
  pr_for_issue,
  read_case,
  ref_error,
  replay_branch,
  replay_commit_message,
  replay_issue,
  replay_marker,
  review_verdict,
  rewrite_callers,
} from "../lib/replay.mjs";

const ID = "replay-v1:stevehetzl/agent-console#45";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const CASE = {
  case_id: ID,
  repo: "stevehetzl/agent-console",
  issue: 45,
  title: "Add X",
  body: "Do X.\n\n",
  base_sha: SHA,
};

test("case_slug and replay_branch make a valid branch from a case id", () => {
  assert.equal(case_slug(ID), "stevehetzl-agent-console-45");
  assert.equal(
    replay_branch("haiku-try", ID),
    "replay/haiku-try/stevehetzl-agent-console-45",
  );
  assert.equal(case_slug("x:a..b.lock"), "a.b-lock");
  assert.equal(case_slug("x:-#lead/"), "lead");
});

test("replay_marker names the label and the case", () => {
  assert.equal(replay_marker("v2", ID), `replay:v2:${ID}`);
});

test("parse_replay_args reads the options", () => {
  const o = parse_replay_args([
    "--dataset",
    "replay-v1",
    "--label",
    "try-1",
    "--ref",
    "feature/x",
    "--model",
    "claude-haiku-5-5",
    "--case",
    ID,
    "--timeout=30",
    "--dry-run",
  ]);
  assert.deepEqual(o, {
    dataset: "replay-v1",
    label: "try-1",
    ref: "feature/x",
    model: "claude-haiku-5-5",
    case: ID,
    timeout_min: 30,
    dry_run: true,
    help: false,
  });
  const base = ["--dataset", "d", "--label", "l", "--ref", "v1"];
  assert.equal(parse_replay_args(base).model, null);
  assert.equal(parse_replay_args(base).timeout_min, 60);
  assert.equal(parse_replay_args(base).dry_run, false);
  assert.equal(parse_replay_args(["--help"]).help, true);
});

test("parse_replay_args refuses what's missing or wrong", () => {
  const error = (argv) => /** @type {any} */ (parse_replay_args(argv)).error;
  const base = ["--dataset", "d", "--label", "l", "--ref", "v1"];
  assert.match(error(["--label", "l", "--ref", "v1"]), /--dataset is required/);
  assert.match(error(["--dataset", "d", "--ref", "v1"]), /--label is required/);
  assert.match(error(["--dataset", "d", "--label", "l"]), /--ref needs/);
  assert.match(error([...base, "--bogus"]), /unknown option --bogus/);
  assert.match(error(["--dataset", "--label", "l"]), /--dataset needs a value/);
  assert.match(
    error(["--dataset", "d", "--label", "a/b", "--ref", "v1"]),
    /--label takes/,
  );
  assert.match(error([...base, "--model", "a b"]), /isn't a model id/);
  assert.match(error([...base, "--timeout", "0"]), /--timeout/);
  assert.match(error([...base, "--ref", "a..b"]), /isn't a branch/);
});

test("ref_error accepts branch, tag and commit names only", () => {
  for (const ok of ["v1", "v1.2.0", "feature/model-input", SHA])
    assert.equal(ref_error(ok), null, ok);
  for (const bad of [
    "",
    "a..b",
    "-x",
    "/a",
    "a/",
    "a//b",
    "a b",
    "a;b",
    "x.lock",
    "$(x)",
  ])
    assert.ok(ref_error(bad), bad);
});

test("read_case reads a case_row input", () => {
  const input = {
    repo: "stevehetzl/agent-console",
    issue: 45,
    title: "T",
    body: "B",
    base_sha: SHA,
  };
  assert.deepEqual(read_case({ case_id: ID, input: JSON.stringify(input) }), {
    case_id: ID,
    ...input,
  });
});

test("read_case refuses a case that can't be replayed", () => {
  const input = {
    repo: "stevehetzl/agent-console",
    issue: 45,
    base_sha: SHA,
  };
  const error = (extra) =>
    /** @type {any} */ (
      read_case({ case_id: ID, input: JSON.stringify({ ...input, ...extra }) })
    ).error;
  assert.equal(
    /** @type {any} */ (read_case({ case_id: ID, input: "{" })).error,
    "its input isn't JSON",
  );
  assert.equal(error({ base_sha: null }), "no base commit");
  assert.equal(error({ base_sha: "0123456" }), "no base commit");
  assert.equal(error({ issue: 0 }), "no issue number");
  assert.equal(error({ repo: "nope" }), "no source repo");
  assert.equal(
    error({ repo: "stevehetzl/pipeline-sandbox" }),
    "its source is the sandbox",
  );
});

test("replay_issue keeps the title and body and ends with the marker in a code span", () => {
  assert.deepEqual(replay_issue(CASE, "l"), {
    title: "Add X",
    body: `Do X.\n\n\`replay:l:${ID}\``,
  });
  assert.deepEqual(replay_issue({ ...CASE, title: "", body: "" }, "l"), {
    title: `Replay ${ID}`,
    body: `\`replay:l:${ID}\``,
  });
});

test("replay_commit_message names the source without an issue reference", () => {
  const m = replay_commit_message(CASE, "l");
  assert.match(
    m,
    /^Replay l: stevehetzl\/agent-console issue 45 at 0123456789ab\n/,
  );
  assert.doesNotMatch(m, /#\d/);
});

test("dropped_paths leaves out the source's workflows and every .env file", () => {
  assert.deepEqual(
    dropped_paths([
      ".github/workflows/ci.yml",
      ".github/dependabot.yml",
      ".env",
      ".env.local",
      "app/.env.example",
      "lib/env.mjs",
      "README.md",
      "docs/.envrc",
    ]),
    [
      ".github/workflows/ci.yml",
      ".env",
      ".env.local",
      "app/.env.example",
      "docs/.envrc",
    ],
  );
});

const CALLER = [
  "name: Implement",
  "on:",
  "  workflow_dispatch:",
  "    inputs:",
  "      issue:",
  "        required: true",
  "",
  "jobs:",
  "  implement:",
  "    uses: stevehetzl/agent-pipeline/.github/workflows/implement.yml@v1",
  "    with:",
  "      issue: ${{ inputs.issue }}",
  "      checks: >-",
  "        npm test",
  "      project_number: 2",
  "    secrets:",
  "      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}",
  "",
].join("\n");

test("rewrite_callers moves every agent-pipeline caller to the ref", () => {
  const { text, callers } = rewrite_callers(CALLER, { ref: "feature/x" });
  assert.equal(text, CALLER.replace("@v1", "@feature/x"));
  assert.deepEqual(callers, [
    {
      path: ".github/workflows/implement.yml",
      from: "v1",
      to: "feature/x",
      model: null,
    },
  ]);
});

test("rewrite_callers keeps quotes, comments, steps and other repos' workflows", () => {
  const src = [
    "jobs:",
    "  a:",
    "    uses: 'stevehetzl/agent-pipeline/.github/workflows/review.yml@v1' # pinned",
    "  b:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: stevehetzl/agent-pipeline/actions/x@v1.2",
    "  c:",
    "    uses: someone/else/.github/workflows/y.yml@v1",
  ].join("\n");
  const { text, callers } = rewrite_callers(src, {
    ref: "v2",
    model: "m",
    takes_model: () => true,
  });
  assert.equal(
    text,
    src
      .replace(
        "review.yml@v1' # pinned",
        "review.yml@v2' # pinned\n    with:\n      model: 'm'",
      )
      .replace("actions/x@v1.2", "actions/x@v2"),
  );
  assert.deepEqual(
    callers.map((c) => [c.path, c.from, c.model]),
    [
      [".github/workflows/review.yml", "v1", "added"],
      ["actions/x", "v1.2", null],
    ],
  );
});

test("rewrite_callers adds the model under with: where the workflow takes one", () => {
  const { text, callers } = rewrite_callers(CALLER, {
    ref: "v2",
    model: "claude-haiku-5-5",
    takes_model: (p) => p.endsWith("implement.yml"),
  });
  assert.equal(
    text,
    CALLER.replace("@v1", "@v2").replace(
      "    with:\n",
      "    with:\n      model: 'claude-haiku-5-5'\n",
    ),
  );
  assert.equal(callers[0].model, "added");

  const not = rewrite_callers(CALLER, {
    ref: "v2",
    model: "m",
    takes_model: () => false,
  });
  assert.equal(not.text, CALLER.replace("@v1", "@v2"));
  assert.equal(not.callers[0].model, "not taken");
});

test("rewrite_callers replaces a model the caller already sets", () => {
  const src = CALLER.replace(
    "      project_number: 2\n",
    "      model: claude-opus-5-5 # now\n      project_number: 2\n",
  );
  const { text, callers } = rewrite_callers(src, {
    ref: "v1",
    model: "claude-sonnet-5-5",
    takes_model: () => true,
  });
  assert.equal(
    text,
    CALLER.replace(
      "      project_number: 2\n",
      "      model: 'claude-sonnet-5-5'\n      project_number: 2\n",
    ),
  );
  assert.equal(callers[0].model, "replaced");
});

test("rewrite_callers adds with: to a job without one, before the next job", () => {
  const src = [
    "jobs:",
    "  review:",
    "    uses: stevehetzl/agent-pipeline/.github/workflows/review.yml@v1",
    "    secrets: inherit",
    "",
    "  other:",
    "    runs-on: ubuntu-latest",
  ].join("\n");
  const { text } = rewrite_callers(src, {
    ref: "v2",
    model: "m",
    takes_model: () => true,
  });
  assert.equal(
    text,
    [
      "jobs:",
      "  review:",
      "    uses: stevehetzl/agent-pipeline/.github/workflows/review.yml@v2",
      "    secrets: inherit",
      "    with:",
      "      model: 'm'",
      "",
      "  other:",
      "    runs-on: ubuntu-latest",
    ].join("\n"),
  );

  const inline = rewrite_callers(
    src.replace("secrets: inherit", "with: { a: 1 }"),
    { ref: "v2", model: "m", takes_model: () => true },
  );
  assert.equal(inline.callers[0].model, "unchanged");
  assert.doesNotMatch(inline.text, /model/);
});

test("declares_input reads a reusable workflow's inputs", () => {
  const wf = [
    "name: Implement",
    "on:",
    "  workflow_call:",
    "    inputs:",
    "      issue:",
    "        type: string",
    '        description: "model: not an input"',
    "      'model':",
    "        type: string",
    "    secrets:",
    "      model_key:",
    "        required: false",
    "jobs:",
    "  x:",
    "    with:",
    "      effort: y",
    "",
  ].join("\n");
  assert.equal(declares_input(wf, "model"), true);
  assert.equal(declares_input(wf, "issue"), true);
  assert.equal(declares_input(wf, "type"), false);
  assert.equal(declares_input(wf, "model_key"), false);
  assert.equal(declares_input(wf, "effort"), false);
  assert.equal(
    declares_input(wf.replace("'model':", "effort:"), "model"),
    false,
  );
  assert.equal(
    declares_input(
      "on:\n  workflow_dispatch:\n    inputs:\n      model: {}\n",
      "model",
    ),
    false,
  );
});

test("pr_for_issue finds the newest PR that closes the issue", () => {
  const prs = [
    { number: 3, body: "Closes #12" },
    { number: 5, body: "Fixes #1" },
    { number: 7, body: "closes #1, and more" },
    { number: 9, body: null },
  ];
  assert.equal(pr_for_issue(prs, 1)?.number, 7);
  assert.equal(pr_for_issue(prs, 12)?.number, 3);
  assert.equal(pr_for_issue(prs, 2), null);
});

test("review_verdict reads the review's label", () => {
  assert.equal(
    review_verdict([{ name: "agent-pr" }, { name: "review-ok" }]),
    "review-ok",
  );
  assert.equal(review_verdict(["review-ok", "review-changes"]), "review-changes");
  assert.equal(review_verdict([]), null);
});

test("case_line prints one line per case", () => {
  assert.equal(
    case_line({
      case_id: ID,
      issue: 4,
      implement: "success",
      pr: 5,
      review: "review-ok",
      minutes: 12.4,
    }),
    `${ID}  issue #4  implement success  PR #5  review review-ok  12 min`,
  );
  assert.equal(
    case_line({ case_id: ID, issue: 4, implement: "failure" }),
    `${ID}  issue #4  implement failure  no PR`,
  );
  assert.equal(
    case_line({ case_id: ID, error: "no base commit" }),
    `${ID}  failed: no base commit`,
  );
  assert.equal(
    case_line({ case_id: ID, skipped: "exists" }),
    `${ID}  skipped: exists`,
  );
});
