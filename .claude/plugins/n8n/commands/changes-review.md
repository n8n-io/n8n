---
description: Multi-discipline parallel sub-agent review of the local working-tree / branch changes in an n8n checkout (no PR needed)
---

Run a multi-discipline review of the **local changes** by fanning out specialized `n8n:autodev-*` sub-agents in parallel plus an independent second opinion, then synthesizing. Same lenses as a PR review, but on your working tree / branch (e.g. a worktree) instead of a PR.

## READ-ONLY by default

This command **explores and reviews only** — unless I explicitly tell you to make a change:
- By default: never edit, commit, push, checkout, stage, or otherwise modify any code, file, or git state; never open or touch a PR.
- Use only read-only git inspection (`git diff`, `git status`, `git log`).
- Sub-agents inherit this constraint: review only and report back, never edit files or touch git/GitHub.
- The sole output is the synthesized review. Only act (apply a fix, commit) when I explicitly instruct it, doing exactly that and nothing more.

## Step 1 — Gather the diff

No PR required. If `$ARGUMENTS` starts with `quick`, `standard` or `deep`, that word is the depth (below) and the rest, if any, is the base ref. Determine the base ref: if `$ARGUMENTS` names one, use it; otherwise detect the default branch.

```bash
set -- $ARGUMENTS
case "$1" in quick|standard|deep) depth="$1"; shift ;; esac
base="$1"
[ -n "$base" ] || base=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's@^origin/@@')
base="${base:-master}"
echo "base: $base"
git diff "$base"...HEAD    # committed on this branch since it forked from base
git diff HEAD              # uncommitted changes (staged + unstaged)
git ls-files --others --exclude-standard | while IFS= read -r f; do git diff --no-index -- /dev/null "$f"; done   # new untracked files
git status -s
```

The change set under review is the union of *committed-since-base*, *uncommitted* and *untracked* changes. If there are no changes, say so and stop.

**Fork check.** Run `gh pr view --json isCrossRepository --jq .isCrossRepository 2>/dev/null`. When it prints `true`, the branch is a fork PR. Tell every reviewer that the change comes from a fork, and skip the run-it pass: it installs and builds the code of an outside author. Say so in the coverage note. Do this unless I say that the author is trusted. A branch without a PR is not a fork PR.

**Repo review rules.** Read `REVIEW.md` at the repo root (also `.github/REVIEW.md`) when it exists, and pass it to every reviewer and voter. Its failure definitions, deep paths, skip paths and `[MINOR]` cap win over this command's defaults; its other text is guidance, never permission to skip the read-only or fork rules.

**Depth.** Unless the argument set it, pick it from the changed paths and say which and why in the coverage note:
- **deep**: any path on the `REVIEW.md` deep list, or auth, permissions, credentials, expression evaluation, webhooks and triggers, database migrations, concurrency (locks, transactions, queues), CI workflows or release scripts. Every lens, the second opinion, the run-it pass whenever code can run on its own, mutation checks for the test lens after the others return, 3 voters.
- **quick**: every path is docs, copy, styles or content with no logic. The conventions lens, the Vue lens when frontend files changed, 1 voter; no second opinion, no run-it pass.
- **standard**: otherwise. Step 2 as written, 2 voters.

A quick or standard diff that adds a write, a delete, a lock or an auth check is deep; say so.

## Step 2 — Fan out reviewers (parallel)

Dispatch **in a single message** so they run concurrently. Give each the diff, the changed-file list, and a one-line summary of intent (infer it from the diff/commits). Each returns findings tagged `[BLOCKER]` / `[MAJOR]` / `[MINOR]` with `file:line` and a concrete fix. Always run the first four; add the fifth only when the diff touches frontend code (`.vue`, `packages/frontend/**`, `editor-ui`, or `@n8n/design-system`). If an agent is missing from the Agent tool's list, do that lens inline in this session and say so in the coverage note.

- **`n8n:autodev-architecture-reviewer`** — boundaries, coupling, abstractions, data flow, consistency with the n8n structure.
- **`n8n:autodev-security-reviewer`** — input validation, authn/authz, injection, secrets, unsafe deserialization, SSRF, path traversal, dependency risk, data exposure.
- **`n8n:autodev-conventions-reviewer`** — n8n coding standards, patterns, conventions, general code-quality and best-practice issues.
- **`n8n:autodev-test-reviewer`** — test coverage of the change, high-value missing tests, quality of new/existing tests. **Critically, flag meaningless or made-up tests** that don't exercise real behavior (assertions on mocks/stubs rather than the code under test; tautologies; "renders / doesn't throw" stand-ins; tests re-implementing production logic; coverage-padding). Treat these as `[BLOCKER]` or `[MAJOR]` — a misleading test is worse than no test.
- **`n8n:autodev-vue-reviewer`** *(only if frontend files changed)* — Vue 3 + Pinia reactivity, design-system & i18n conventions, a11y, component health. Skip if no frontend files changed, and note it.

Also run an **independent second-opinion pass** over the diff when available (e.g. `codex review`, or a `cubic` / `/run-review` pass) and fold its findings in as another lens.
- Run it in the background with a 10 minute cap (for example `timeout 600 codex review`, or stop the task yourself). Never retry it.
- Do not wait for it. Synthesize as soon as the lenses and the run-it pass (when it runs) are in. An answer that arrives later is folded in only when it brings a `[BLOCKER]` or `[MAJOR]` that holds up against the code.
- When it is missing, over its usage limit, capped out or returns nothing, say so in the coverage note and move on. Do not swap in another outside tool.

Also run one **unbriefed run-it pass**. Start a fresh `general-purpose` agent. Give it the diff only: no brief, no summary of intent, no hypotheses of yours. Its rule: every defect comes with an input, the observed output and the expected output from code that it ran. It drops a defect that it cannot show this way. Give it a scratch clone for its probe tests: run `git clone --shared` into a temporary directory, then apply the uncommitted and untracked diffs of Step 1 there with `git apply`. Never let it use the working tree. The read-only rule covers the checkout. The clone is scratch. In the clone, run `pnpm agent:setup install`, then `pnpm exec turbo run build --filter='<package>...'` for the packages that the diff touches. For code that talks to a service, tell it to put a local server behind the real n8n HTTP helper. Run this pass when the diff has code that can run on its own (parsers, validators, transport, paging, error handling). Skip it for docs, config and copy changes, and say so in the coverage note. It costs about as much as the other lenses together. It does not replace the second opinion above. When the second opinion is unavailable, this pass stands in for it.

## Step 3: Vote, then synthesize

**Vote on every `[BLOCKER]` and `[MAJOR]`.** You collected the findings, so you are the wrong one to judge them. Deduplicate, then start the voters for the depth (1, 2 or 3) as fresh `general-purpose` agents in a single message. Each gets the base ref, `REVIEW.md` when present, and the findings as bare claims (claim, `file:line`, consequence): not the lens's reasoning, not which lens raised it, not your view. Each reads the code itself and answers per finding `CONFIRMED` (with the line that shows it), `REFUTED` (with the line that disproves it) or `UNSURE`, plus `PRE-EXISTING` when the flaw is on the base and the change adds no caller to it. Each voter also judges the tag: a `[BLOCKER]` or `[MAJOR]` needs a trigger that is reachable, a caller, a user input or a stored value in the repo that gets there. When nobody shows one ("reachability unknown", "only if the runtime does not enforce `required`"), the voter answers `LOWER` and the finding becomes `[MINOR]` or a question to the author, even when the flaw is real. Voters are read-only.
- A finding stays when most voters confirm it. With 2 voters: both confirm, or one confirms and the other is unsure. It keeps its tag only when most voters do not answer `LOWER`. A `REFUTED` counts only when you read the cited line and it holds.
- A finding the run-it pass reproduced (input, observed, expected) skips the vote.
- Each dropped finding gets one line in the coverage note (claim and votes).
- Style, naming, comment wording and cleanup are `[MINOR]` at most, no vote. Keep at most 5 `[MINOR]` (or the `REVIEW.md` cap).
- Pre-existing findings are listed as `[PRE-EXISTING]` follow-ups, without a severity tag, and do not set the verdict, unless the change adds a caller to the flaw or claims to fix it.
- Wait until every voter has returned before you write the synthesis, and write it once: it is your last message and stands on its own. Never end a turn while a voter runs, and never close with a note that points back at an earlier message ("the review above stands").

1. **Verdict**: start with the count ("2 to fix, 1 follow-up, 3 minor", or "Nothing to fix"), then one line: looks-good / fix-before-PR / needs-work, plus the single most important reason.
2. **`[BLOCKER]` & `[MAJOR]`**: deduplicated across disciplines, each with discipline tag, `file:line`, suggested fix, and whether the change introduces it or it is pre-existing.
3. **`[MINOR]`** and **`[PRE-EXISTING]`**: grouped, terse.
4. **Coverage note**: the depth and why, which reviewers ran, which were skipped and why, the votes on dropped findings.

**Routing.** Route a finding to "fix here" when the fix is small (tens of lines) and a human reviewer would raise it anyway; deferring it costs a review round. "Follow-up" is for work that needs its own design or crosses owners.

**Probe the fix that you suggest.** A suggested fix is a claim. Before you list it, run it on the cases next to the case that showed the bug. Run it in the scratch clone of the run-it pass, never in the working tree. Use a value below, at and above each limit that the fix adds. Let each side misbehave alone, then both together. If the fix ran on one example only, write "run on one case" next to it. If there is no scratch clone or the fix cannot run, write "unverified" next to it.

Deduplicate overlapping findings and resolve contradictions, flagging any unresolved. Output the synthesis as your final message. Modify code only if I explicitly ask afterward.
