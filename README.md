# dsh-autoloop (L1)

Requirement-to-evidence gate runner for DSH. It does not "write the system for you";
it makes every phase end in a machine-checkable verdict, so an agent loop can iterate
without a human until the gates are green.

## What is in the box

| Path | Role |
| --- | --- |
| lib/index.js | host half: registers the runtime skill on load, and in native mode the model tools |
| skill/SKILL.md | the operating procedure the agent follows |
| templates/ | 35 project artifacts (spec, plan, perf, defects, runbook, ops, retire...) + 3 reference project gates |
| gates/gate.sh | entry point: one gate per call, four exit codes |
| gates/judge.mjs | the mechanical judgments (spec/plan/trace/node/baseline/perf/defects/release/ops/retire) plus `result --from junit|tap --map|--suggest-map`, `baseline --from junit|tap`, `baseline --coverage lcov`, `baseline --hash`, `defects --stats|--trend` |
| bin/autoloop.mjs | `init` scaffold, `scan` inventory, `adopt` entry-point advice (`--explain`), `run` execute case commands (`--jobs N`), `status` records, `gate` runner, `next` what to green, `doctor` health, `report` acceptance (`--junit-out`) |
| tests/cli.selftest.sh | 113 smoke checks of the CLI (runs in mktemp, never touches your repo) |

## Roadmap

[ROADMAP.md](ROADMAP.md) lists the capabilities that are *not* implemented yet, with the concrete
judgement rule, files to touch, selftest cases and risks for each. Nothing in it changes current
behaviour; it exists so the next slice is a decision, not a rediscovery.

## Exit codes

| code | meaning |
| --- | --- |
| 0 | pass |
| 1 | fail |
| 2 | cannot judge yet (not implemented / missing input) |
| 3 | not applicable (conditional gate, see brief.md target:) |

Callers must treat only 0 as success. 3 is not 0: it must carry a reason into ACCEPTANCE.md.

## Quick start

    npx dsh plugin --profile <non-desktop-profile> add dsh-autoloop
    cd my-project && npx autoloop scan .     # see what init is about to touch
    npx autoloop init                        # scans again, then copies the skeleton
    bash gates/gate.sh G0

## Scanning before you adopt (brownfield)

`autoloop scan [<dir>]` is read-only and answers "what am I plugging into":

    npx autoloop scan .              # human report
    npx autoloop scan . --json       # machine readable (same object)
    npx autoloop scan . --write      # also save .autoloop/scan.json
    npx autoloop scan . --draft      # also write module-derived spec/plan drafts
    npx autoloop scan . --brief      # reading assignment only (default)
    npx autoloop scan . --agent      # run scan.agent.command once, keep its draft

It reports git state (branch, dirty files, last commit date), whether the skeleton is
already initialized, template conflicts (same-named file with *different* content, which
`init` will therefore skip), language / package manager / lockfile, test frameworks
(unit and e2e), CI and container evidence, existing docs with their h1/h2 headings, and
suggestions: target, REQ granularity, which files belong in `shared_paths`, and which
gates are already at risk.

`init` runs the same scan **before** copying anything, so conflicts are named up front
instead of showing up as an anonymous "skipped N files". It also writes
`01-spec/doc-outline.seed.txt` from the headings of your existing docs: review it, then
use it to fill `01-spec/doc-outline.txt` (the denominator of the G1 coverage check). The
seed never overwrites the real outline, and nothing outside the skeleton is modified.
When modules are found it also writes `01-spec/code-outline.seed.txt` (one module directory
per line): rename it to `code-outline.txt` for `provenance: code | mixed`. Both seeds are
inputs, not verdicts - G0 stays red until the human-reviewed file is in place.

### L4: a plan draft from the module graph

Layer 4 reads structure, not intent. It finds the source root (`src`/`lib`/`app`/`internal`/
`cmd`/`pkg`/`packages`), enumerates modules, attributes existing test files to modules,
tracks relative imports between modules (`from "../x"`, `require("../x")`) and reports
import cycles. From that it writes two drafts:

- `01-spec/requirement.draft.md` - one REQ per module: source, priority, then `<待填>` for
  the statement and the acceptance item. The placeholders are deliberate: a rule can see
  that `src/orders` exists, not what a correct order is. `G1` stays red until a human or
  agent reads the code and writes a behaviour assertion.
- `03-plan/plan.draft.yaml` - one node per module with `write_paths: [<module>/, 05-test/cases/T-00X.md]`,
  `deps: []` (import edges are printed as comments only; whether they are prerequisites is
  a design decision, not a graph fact).

Nothing is merged automatically: drafts never overwrite `requirement.md` / `plan.yaml`,
and copying a draft verbatim still fails G1 on `<待填>`. `init` generates both drafts when it
finds modules; `scan --draft` regenerates them for an already-initialized repo.

## Choosing an entry point: adopt

`autoloop adopt [<dir>]` is read-only advice, never a gate. It separates what the tool can
see from what only you know:

- **assets** (machine): docs in `00-docs` (the template README does not count), modules and
  source files, test frameworks, existing results / cases / defects / change requests,
  whether the skeleton is initialized, whether git is a repository.
- **intent** (human): `greenfield | extend | bugfix | test-only`, from `--intent <kind>` or
  `- intent:` in `01-spec/brief.md`. Without it adopt infers from assets and says so.

    npx autoloop adopt .                          # scenario, provenance, missing, next steps
    npx autoloop adopt . --intent bugfix --json    # machine readable
    npx autoloop adopt . --write                  # save .autoloop/adopt.json (still no verdict)

| scenario | assets + intent | suggested provenance | first gate that objects |
| --- | --- | --- | --- |
| S1 | docs, greenfield | doc | G1: needs doc-outline + REQ |
| S2 | docs + test docs, no code | doc | G1: needs results with real evidence |
| S3 | docs + code | mixed | G1: code side has not been read |
| S4 | code only | code | G1: needs code-outline + code-read |
| S5 | extending existing code | mixed, code when docs are absent | G6: change request missing |
| S6 | bugfix | mixed when docs exist, code otherwise | G6: defect lacks a real red run |
| S7 | test-only finish | code | G1: reverse REQ missing (evidence has no denominator) |

Exit codes: 0 classified, 2 nothing to classify (S0: no docs and no code). The result never
feeds a gate. G0 only prints a non-blocking note when `.autoloop/adopt.json` disagrees with
`provenance:` in `01-spec/brief.md`: a wrong classification is a human decision the gates
catch later, not something adopt can prevent.

## Executing acceptance cases: run

`autoloop run` is the only supported way to produce `05-test/results/` rows from case files,
and it writes the evidence before the row:

    npx autoloop run --node T-001 --builder alice --verifier bob
    npx autoloop run --builder alice --verifier bob --dry-run    # print the commands only

It reads `05-test/cases/*.md` (with `--node`, only the case files listed in that node's
`write_paths`): `case_author:`, `- 覆盖需求:`, `- 覆盖验收:`, `- 类型:`, and `- 执行:` (the
command). It runs that command with `bash -c` in the repo root, writes stdout/stderr plus
exit code to `06-evidence/<REQ>/<T-id>-<run_id>.log`, and writes the 15-column row to
`05-test/results/<T-id>-<run_id>.json` with `commit = git rev-parse HEAD`.

    npx autoloop run --builder alice --verifier bob --jobs 4      # run cases concurrently

Refusals (rc=2, nothing written for that case): missing `- 执行:` or a `<待填>` placeholder,
missing `case_author`, `case_author == builder`, `builder == verifier`, not a git repo, a
coverage pair that cannot be matched one-to-one, or `- 执行:` pointing at test files that contain
no assertion at all (an empty shell must not pass; write `- 断言: 无（<reason>）` to waive it).
The row records `assertion_count`; G9 refuses a P0 result whose count is 0 without a waiver.
`--jobs N` only changes how many run at once — each case still writes its own evidence and row.
Exit codes: 0 all pass, 1 any fail, 2 nothing runnable.

`--junit-out <file>` on `autoloop report` exports the acceptance rows as junit XML, so a CI job
can consume the same verdict the gate produced (the XML is a generated view, never an input).

## Baselines from a real test report

G7 compares the current run with `.autoloop/baseline.json`. A brownfield project can lock it
from an actual report before any REQ exists:

    node gates/judge.mjs baseline --from junit report.xml --write
    node gates/judge.mjs baseline --from tap report.tap --write
    AUTOLOOP_BASELINE_REPORT=report.xml node gates/judge.mjs baseline --check

A report baseline locks test *identities* and their pass/fail, never behaviour: it says
"these tests passed at commit X", not "these behaviours are unchanged". G7 returns 2
(cannot judge) when the baseline came from a report but no current report is provided.

Two weaker-but-cheaper proxies are available when no test report exists:

    node gates/judge.mjs baseline --coverage coverage/lcov.info --write   # lock covered lines
    AUTOLOOP_BASELINE_COVERAGE=coverage/lcov.info node gates/judge.mjs baseline --check
    node gates/judge.mjs baseline --hash src/core.js --write             # lock a file fingerprint
    AUTOLOOP_BASELINE_HASH=src/core.js node gates/judge.mjs baseline --check

A coverage baseline locks *which lines were executed*, not what they compute: lines covered before
must still be covered (deleting tests or orphaning a path fails G7), newly added uncovered lines do
not fail. A hash baseline only proves a file has not changed silently — it cannot prove the file is
correct. G7 returns 2 when the baseline needs a report/coverage/hash input that was not supplied.

## Configuring the scan

The defaults assume conventional layouts (`src/`, `packages/*`, `docs/`). When a repo does
not follow them, do not make the tool guess: put `autoloop.config.json` at the repo root
(or point at another file with `--config <file>`).

    {
      "sourceRoots": ["server", "client"],
      "modules": { "globs": ["services/*"] },
      "testGlobs": ["**/*.test.ts", "tests/**/*.py"],
      "docsDirs": ["spec", "docs"],
      "aliases": { "@srv": "server" },
      "exclude": ["generated"],
      "maxDepth": 8
    }

| key | meaning |
| --- | --- |
| `sourceRoots` | directories whose children are modules (`server/api`, `client/web`) |
| `modules.globs` | module directories matched against the whole tree (`services/*`); wins over `sourceRoots` |
| `testGlobs` | which files count as tests; replaces the built-in heuristics |
| `docsDirs` | directories scanned for requirement headings (default `docs doc documentation 00-docs`) |
| `aliases` | import prefix to path map (`@srv/x` -> `server/x`), used when drawing module edges |
| `exclude` | path prefixes skipped entirely |
| `maxDepth` | directory depth limit, default 8, hard cap 24 (files still capped at 4000) |

Every key can be overridden per run: `--src`, `--modules-glob`, `--docs-dir` (repeatable),
`--depth`, `--config`. The command line wins over the file; unknown keys are reported and
ignored. Auto-detection is used only when no config is found: Maven/Gradle (`pom.xml`
`<module>` list, or a single `src/main/java`), Go (`cmd/`, `internal/`, `pkg/` children),
monorepos (`packages/*`, `apps/*`), Python (`src/<pkg>`).

When the walk is cut by the depth limit or the 4000-file cap the report says
`已到深度上限 ...`: conclusions hold for what was scanned, and *not scanned* is printed,
never silently treated as *absent*.
## Code reading: brief, agent, native

`scan` (and therefore `init`) always writes a reading assignment:

- `.autoloop/read-list.json` - modules, files with line counts, entry points, test files,
  truncation flags, and the instructions for the reader.
- `01-spec/code-map.draft.md` - module table, import edges, and the files to read per module.

Who does the reading is a config choice:

    { "scan": { "codeReading": "brief",
                "agent": { "command": ["node", "tools/read-agent.mjs"], "timeoutMs": 600000 } } }

| mode | what `scan` does | what S1 must do |
| --- | --- | --- |
| `brief` (default) | writes the assignment only | a reading agent reads the files and writes `01-spec/code-read.md`: module -> files read -> conclusion -> uncertainty. Each REQ gets `- 依据: code:<path>#Lx-Ly` (or `doc:<section>`) |
| `agent` | runs `scan.agent.command`, feeds the assignment as JSON on stdin, expects one JSON object back | reviews that draft item by item and still writes `01-spec/code-read.md` |
| `native` | writes the assignment only; the reading is then driven by the plugin's model tools inside DSH (no external command) | calls `autoloop_read_code`, reads every file for real, submits through `autoloop_write_code_read` |

CLI overrides, in order of precedence over the file: `--brief`, `--agent`, `--native`,
`--agent-command "<cmd>"` (an empty value clears the command), `--agent-timeout <ms>`.

The runner contract: stdin is the assignment; stdout is exactly one JSON object, no
markdown fence:

    {"summary": "...",
     "modules": [{"dir": "packages/api", "responsibility": "...",
                  "behaviors": ["..."], "references": ["..."], "uncertainties": ["..."]}],
     "open_questions": []}

`AUTOLOOP_READ_LIST` points at the assignment file. A timeout, a non-zero exit,
unparseable output, empty `modules`, or modules that match nothing in the assignment all
exit **2** and write `.autoloop/agent-read.last.log`. Any previous `agent-read.json` /
`01-spec/code-read.draft.md` is deleted on failure, so a stale draft cannot pass as this
run's work. There is no fallback to `brief`: "could not determine" must never read as
"read".

Agent output is a draft (`reviewed: false`), never evidence. G1 checks facts only: every
`code:` path in a `依据` line must exist; if `.autoloop/agent-read.json` exists,
`01-spec/code-read.md` must mention every module it lists (an unreviewed draft does not
count as reading); G3 requires every module in the read-list to appear in
`code-read.md`. Whether the reading is *correct* is not machine-checkable - that stays
with the verifier.

### mode native: no external command

`codeReading: "native"` keeps the whole loop inside DSH: the plugin registers five
model tools and the agent in the current session does the reading (plus one read-only
classification tool that is available regardless of mode).

| tool | what it does |
| --- | --- |
| `autoloop_adopt` | classify the scenario from assets + `intent` and return the same advice the CLI prints (`write: true` saves `.autoloop/adopt.json`); never a verdict |
| `autoloop_scan` | scan the project and return the same report the CLI prints (`write: true` also saves `.autoloop/scan.json`) |
| `autoloop_read_code` | write `.autoloop/read-list.json` + `01-spec/code-map.draft.md` and return the reading assignment to the model |
| `autoloop_write_code_read` | validate coverage, then write `01-spec/code-read.md` and `.autoloop/code-read.json` |
| `autoloop_gate` | run one gate (`G0`..`G11`, optional `node`) and return its exit code, verdict and detail |

`autoloop_write_code_read` refuses (`ok: false`, nothing written) when the markdown is
shorter than 200 characters or omits any module: "not written" must never read as
"read". Native tools do not decide verdicts - `autoloop_gate` only reports the exit
code of `gates/gate.sh`, which is the same contract as the CLI.

    { "scan": { "codeReading": "native" } }

## Brownfield: truth source, junit, change requests, defects

Adopting an existing codebase needs four things a greenfield run never asks for:

1. **Truth source (`provenance:` in `01-spec/brief.md`)** - `doc` (default), `code`, or `mixed`.
   `code` makes `01-spec/code-outline.txt` the coverage denominator and requires `01-spec/code-read.md`
   to cover every module plus `- 依据: code:<path>#Lx-Ly` on every REQ. G0 refuses a `doc` run whose
   `00-docs/` holds only the template README; G1 refuses a `doc-map.md` that maps outline entries which
   do not exist (hand-written fiction).
2. **junit import** - `node gates/judge.mjs result --from junit <report.xml> --map <map.json>` writes the
   15-column result rows. junit only supplies pass/fail and timing; REQ, acceptance, roles, commit and
   evidence come from the map, and an unmapped test case fails the import (no batch rubber-stamping).
   `skipped` is not `pass`: rerun it, or mark `waived: true` with an ADR.
3. **Change requests (`01-spec/changes/CR-*.md`)** - once frozen, every `req_rev` bump needs one CR to
   account for it. `judge changes` checks the fields, approver != author, that versions 2..N are each
   covered exactly once, that affected REQs carry `- rev: <new>` and that the voided evidence files
   exist. `trace` then rejects result rows whose `req_rev` is stale. G6 runs both.
4. **Defects shine red first (`05-test/defects.csv`, 10 columns)** - blocker/major need `fail_commit`,
   an existing `fail_evidence` file, `fixed_commit` and a passing regression test. In a git repo the
   fail commit must be a strict ancestor of the fix commit, so "I tested it after the fix" cannot pass
   as a red run. An open defect is one whose `closed_by`/`closed_at` are empty: G6 refuses to pass while
   a blocker is open, `release` refuses while any blocker/major is open, and a rise in open blocker+major
   versus the previous snapshot (`.autoloop/defect-history.jsonl`) fails as well. `defects --stats`
   prints the current ledger, `defects --trend` the history.
5. **junit mapping drafts** - `result --from junit report.xml --suggest-map map.json` writes a draft
   mapping by matching test names against `05-test/cases/*.md`. Each entry carries `confidence`
   (high/medium/low); the draft is not a verdict, so empty roles, commit and evidence must be filled by
   hand before `--map` will import it.

## Proxy metrics are not proofs

`adopt` asset detection, assertion counts, coverage baselines and junit mappings are proxies. They catch
the cheap lies (empty tests, deleted tests, silent edits, batch rubber-stamping) and are explicitly not
behaviour equivalence: a covered line can still be wrong, a test with assertions can still assert the
wrong thing, and a mapping can be plausible and false. Where the only honest answer is "cannot judge",
the gate returns 2 instead of inventing a pass.

## Scope of L1

Entry-point selection ships as `autoloop adopt` (CLI + `autoloop_adopt` tool): it reads assets,
takes `intent` from the human, and prints scenario / suggested provenance / missing artifacts /
next commands. It never decides a gate.

Implemented judgments: G0 intake (with provenance), G1 spec (doc/code/mixed denominators), G3 plan,
G4 node, G6 traceability+defects+change-requests, G7 baseline, G9/G10/G11 conditional. Original list:
G7 baseline, plus G9/G10/G11 conditional gates. G2 (design freeze), G5 (E2E) and
G8 (reproducible delivery) now ship **reference implementations** in
`templates/gates/project/`; they judge structure, not taste:

- G2: modules/failure-modes/out-of-scope sections exist, the module table has rows, the
  data model has entities, at least one ADR states its rejected options, perf.md carries
  an env (cpu/ram_gb/os) and a collection method. It never says "this architecture is good".
- G5: at least one `kind=e2e` result is `pass` **and** its evidence file exists **and** it
  has run_id+commit, plus `06-evidence/E2E/` holds a screenshot or log. Unit tests cannot
  satisfy it.
- G8: `08-delivery/run-all.sh` parses and is executable, VERSION matches CHANGELOG, a
  lockfile exists, and a REPRO log carries `sha256` + `run_id`.

G1 and G3 also check that reading claims point at real files and cover the declared
modules (see *Code reading* above); they never judge whether the conclusion is right.

G7 stays project-optional: without `gates/project/G7.sh` only the structural baseline runs.
A generic plugin cannot judge "is this architecture good", so every project gate proves
*that the artifact exists and is consistent*, never *that it is wise*.

## Records

Every verdict — including the ones run through `08-delivery/run-all.sh` — appends one line
to `.autoloop/gate.json` from inside `gates/gate.sh` (last 200 kept). `autoloop status` and
`autoloop next` read that file, so a suite run that bypasses the CLI still leaves a trail.

## Two things that must stay true

1. Verdicts come from process exit codes. No model transcript is a gate result.
2. rc=2 (cannot judge) is never folded into rc=0, and rc=3 (not applicable) must carry its
   reason into ACCEPTANCE.md.