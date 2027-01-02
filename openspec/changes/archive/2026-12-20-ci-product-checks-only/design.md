# Design: CI checks the product; the process is checked where the work is done

Issue: torrent-tv/meta#553. Facts first, each with its anchor (line numbers of this branch's base,
`c775a54`), then the decisions. The words of the owner are quoted from the issue.

## Facts

1. `.github/workflows/main.yml`, job `checks` (198-304): the process steps are at 232-298, the
   product step `Lint and tests` at 300. Job `plan` (169-196) adds a `Checks of <sha>` leg for each
   commit that adds a changeset; `required` (321) needs `plan`, `checks`, `build` and names no
   step. The job has `permissions: pull-requests: read` (comment: "The commit check lists a pull
   request's commits through the API") and the job `env` `HEAD_SHA`, which only the dropped steps
   read.
2. `scripts/check.sh:1385`: `all) tools && pins && workflow_pins && workflow_tokens &&
   workflow_refs && commit_msg_bot && tests && image`. `.github/workflows/dependencies.yml:255`
   runs `all` on every commit the App prepares, after `yq-install` (65) and
   `.githooks/commit-msg` (242).
3. `yq` has two kinds of user in this repository: the workflow checks (`workflow_tokens` 822,
   `workflow_refs` 988, `commit_msg_bot` 1029 call `yq_pinned`), which are dropped, and the job
   `install` of `main.yml` (step `yq is the pinned version` 602; yq reads at 646 and 664), which
   stays. So `yq_install`, its constants and `test/check-yq-install.test.js` stay; the `Checks`
   step (260) and the `dependencies.yml` step (65) lose their user.
4. `.githooks/commit-msg` is run by `sh` and read by `dependencies.yml:242`; `commitlint.config.mjs`
   is read only by the `commitlint` step of `main.yml` (232-251).
5. Package directories (every tracked `package.json`): the root only. `.npmrc` there:
   `script-shell=bash` and `save-exact=true`. Missing: none.
6. No test of `.githooks/commit-msg` exists (`git ls-files | grep commit-msg` finds the hook only).
   `npm test` is `biome lint . && node --test`, so a file under `test/` runs in `Lint and tests`.

## Steps of job `checks`

K = kept, D = dropped. "Words" are the owner's, 2026-12-20.

| Step (`main.yml`) | | Decided by | Check goes to |
|---|---|---|---|
| Commit messages follow Conventional Commits (232) | D | «тогда именование веток и комитов иди и задай в рулсетах» | rulesets: commit header, line length 100 |
| Branch name names a task (252) | D | same | rulesets: branch name |
| Dependencies are pinned exactly (255) | D | «при установке зависимости проверяй а не каждый раз в пайплайне» | agent hook H3 and `.npmrc` `save-exact=true` |
| yq is the pinned version (260) | D | no user left in `checks` (fact 3); issue item 3, "a step with no remaining user is deleted" | nowhere (job `install` keeps its own step) |
| Workflow tools are pinned exactly (262) | D | «все проверки должны быть в хуках клода и кодекса» | agent hook H4 (on edit of a workflow) |
| The dependency job gives no token to package code ... (264) | D | issue item 3 ("every `The dependency job ...` step") | nowhere |
| The dependency job starts from the tip of main (266) | D | same | nowhere |
| The dependency job refuses a commit message the hook refuses (268) | D | same; the App's own check stays in `dependencies.yml` (item 2) | nowhere (see "The App's commit message") |
| Workflow checks fail on bad input (270) | D | self-test of the three above | nowhere |
| Pull request adds a changeset (272) | K | issue item 2 | |
| Changeset checks fail on bad input (275) | D | self-test of the three changeset checks | nowhere |
| Pull request carries no copy of a commit on main (277) | D | «какой нахер смотрит на майн?!» | nowhere |
| Changesets of the pull request are plain text without markers (284) | D | issue item 3 | agent hook H5 (context on edit, no refusal) |
| Every commit of the pull request adds a changeset and holds more than openspec/ or changeset files (287) | D | «мы должны проверять рабочие подходы определенные на уровне проекта а не эту херь!!!»; «одна задача - один комит»; «убери ка нахуй прекомит и препуш хук. все проверки должны быть в хуках клода и кодекса» | agent hook H2 |
| Commits do not change an existing changeset (290) | D | issue item 3 | nowhere (H2 has no such case) |
| Node and npm are the pinned versions, install (229-231) | K | product | |
| Lint and tests (300), job `build`, job `required` | K | product / "Required checks" kept | |

## Functions of `check.sh` and their users

Users are found with `git grep -n -w <name> -- scripts .github test`.

| Name (`check.sh`) | Used by | Decision |
|---|---|---|
| `pins` (52) | step, `all` | delete |
| `copies` (129) | step | delete |
| `changeset_format` (192) | step | delete |
| `changeset_files` (153) | `changeset_format`, `commit_changesets` | delete |
| `changeset_problem` (159) | `changeset_format`, `changesets_selftest` | delete |
| `revisions_readable` (117) | `copies`, `changeset_format`, `commit_changesets` | delete |
| `commit_changesets` (216) | step, `.githooks/pre-push`, `test/check-commit-changesets.test.js` | delete |
| `changesets_selftest` (255) | step | delete |
| `yq_install` (568), `YQ_*` constants | job `install` of `main.yml`, `check-yq-install.test.js` | keep |
| `yq_pinned` (599) | `workflow_tokens`, `workflow_refs`, `commit_msg_bot` | delete |
| `workflow_pins` (611) | step, `all`, `workflow_selftest` | delete; meta's hook H4 holds its definition of a pin |
| `workflow_tokens` (822), `WORKFLOW_PUSHES`, `DEPENDENCY_TOKEN_STEPS`, `DEPENDENCY_WORKDIR` | step, `all`, `workflow_selftest` | delete |
| `workflow_refs` (988) | step, `all`, `workflow_selftest` | delete |
| `commit_msg_bot` (1029) | step, `all`, `workflow_selftest` | delete |
| `workflow_selftest` (1107) | step | delete |
| `isolate_git` (91), `expect` (98) | only the self-tests above | delete |
| `CHANGESET_DIR`, `CHANGESET_EMPTY_ALLOWED` | only the changeset functions | delete |
| `tools`, `tests`, `image` | `all`, steps, `test/image-build.test.js` | keep |

The usage lines in the header and in `*)`, and the dispatcher lines, lose the deleted names;
`all)` becomes `tools && tests && image`. The comment above the workflow block
(same in four repositories) is rewritten for the one function left, `yq_install`.

Files to delete: `.githooks/commit-msg` (moved), `.githooks/pre-push`, `commitlint.config.mjs`,
`test/check-commit-changesets.test.js`. Files to edit: `.github/workflows/main.yml`,
`.github/workflows/dependencies.yml`, `scripts/check.sh`, `AGENTS.md` (94-106),
`test/check-yq-install.test.js` (see below). Archived OpenSpec changes and CHANGELOG entries
(`CHANGELOG.md:349`) are history.

## Decisions

### The App's commit message

`dependencies.yml`, step "Test every commit, oldest first", checks the message of each commit
the App prepares, because the App bypasses the rulesets (issue item 2). The line
`sh .githooks/commit-msg "$RUNNER_TEMP/commit-msg"` becomes
`sh scripts/commit-msg.sh "$RUNNER_TEMP/commit-msg"`; the file is `.githooks/commit-msg` moved
with `git mv`, rules unchanged. Its header comment drops the sentence about `core.hooksPath` and
the mention of the commitlint step, and says it is run by `dependencies.yml`. The step
`yq-install` before the loop is deleted: after the change `all` reads no workflow. `commit_msg_bot`,
which checked that the loop calls the hook, is deleted; the new `test/commit-msg.test.js` is the
check of the script's rules (the one named in the issue's AC1).

### `test/check-yq-install.test.js`

It stays, because `yq-install` stays. Its cases that read the dropped steps change: the case
"main.yml job checks installs yq before the first step that reads the workflows" (219) and
"dependencies.yml job update installs yq before the step that runs check.sh all" (230) are
deleted; "the yq install steps hold no token, secret or env" (282), "no workflow repeats the yq
version" (294), "no statement says that yq comes from the runner image" (300) and the case on
`AGENTS.md` (315) are narrowed to the files and steps that remain. The test writer decides each
against the code.

### `.npmrc`

`.npmrc` has `save-exact=true` (fact 5). The hook H3 relies on it; no change here.

## Unknowns

None that the design rests on. Whether H4 keeps the definition of a pin of `workflow_pins` is
meta's: this repository keeps no copy.
