---
description: Multi-discipline parallel sub-agent review of the local working-tree / branch changes in an n8n checkout (no PR needed; optional leading words quick/standard/deep, fix or fix:all, rounds:N, push)
---

Run a multi-discipline review of the **local changes** by fanning out specialized `n8n:autodev-*` sub-agents in parallel plus an independent second opinion, then synthesizing. Same lenses as a PR review, but on your working tree / branch (e.g. a worktree) instead of a PR.

## READ-ONLY by default

This command **explores and reviews only** — unless I explicitly tell you to make a change:
- By default: never edit, commit, push, checkout, stage, or otherwise modify any code, file, or git state; never open or touch a PR.
- Use only read-only git inspection (`git diff`, `git status`, `git log`).
- Sub-agents inherit this constraint: review only and report back, never edit files or touch git/GitHub.
- The sole output is the synthesized review. Only act (apply a fix, commit) when I explicitly instruct it, doing exactly that and nothing more. Fix mode (below) is that instruction, for the working tree and local commits of the current branch only.

## Step 1 — Gather the diff

No PR required. `$ARGUMENTS` may start with `quick`, `standard` or `deep` (the depth, below) and with the fix mode words `fix`, `fix:major`, `fix:all`, `rounds:N` and `push` (Fix mode, below), in any order; the rest, if any, is the base ref. Determine the base ref: if `$ARGUMENTS` names one, use it; otherwise detect the default branch.

```bash
set -- $ARGUMENTS
while [ $# -gt 0 ]; do
  case "$1" in
    quick|standard|deep) depth="$1" ;;
    fix|fix:major) fix=major ;;
    fix:all) fix=all ;;
    rounds:*) rounds="${1#rounds:}" ;;
    push) push=yes ;;
    *) break ;;
  esac
  shift
done
echo "depth: ${depth:-auto} fix: ${fix:-off} rounds: ${rounds:-default} push: ${push:-no}"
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
- Tell it to also run the most common input a user gives, with every optional field left at its default, in a setup that is not the default one (for dates and times: an expression such as `$today` in a workflow time zone other than UTC). The tests in the change usually set every option, so they do not show this case.
- Tell it to report behaviour that would surprise a user as `[MINOR]`, with the input, the observed output and the output the user expects, also when the base gives the same result. It never reports it as an untagged note ("behaviour to note", "same as the old code").

## Step 3: Vote, then synthesize

**No untagged note is lost.** Read each lens report and the run-it report for text with no tag: a "behaviour to note", "same as the old code", an observation under its own heading. Give each one a tag and send it through the steps below like any finding, or write one line in the coverage note that says why it is not a finding. Never drop it without that line.

**Vote on every `[BLOCKER]` and `[MAJOR]`.** You collected the findings, so you are the wrong one to judge them. Deduplicate, then start the voters for the depth (1, 2 or 3) as fresh `general-purpose` agents in a single message. Each gets the base ref, `REVIEW.md` when present, and the findings as bare claims (claim, `file:line`, consequence): not the lens's reasoning, not which lens raised it, not your view. Each reads the code itself and answers per finding `CONFIRMED` (with the line that shows it), `REFUTED` (with the line that disproves it) or `UNSURE`, plus `PRE-EXISTING` when the flaw is on the base and the change adds no caller to it. Each voter also judges the tag: a `[BLOCKER]` or `[MAJOR]` needs a trigger that is reachable, a caller, a user input or a stored value in the repo that gets there. When nobody shows one ("reachability unknown", "only if the runtime does not enforce `required`"), the voter answers `LOWER` and the finding becomes `[MINOR]` or a question to the author, even when the flaw is real. Voters are read-only.
- A finding stays when most voters confirm it. With 2 voters: both confirm, or one confirms and the other is unsure. It keeps its tag only when most voters do not answer `LOWER`. A `REFUTED` counts only when you read the cited line and it holds.
- A finding the run-it pass reproduced (input, observed, expected) skips the vote.
- Each dropped finding gets one line in the coverage note (claim and votes).
- Style, naming, comment wording and cleanup are `[MINOR]` at most, no vote. Keep at most 5 `[MINOR]` (or the `REVIEW.md` cap).
- Pre-existing findings are listed as `[PRE-EXISTING]` follow-ups, without a severity tag, and do not set the verdict, unless the change adds a caller to the flaw, makes it reach a new field or path (the base moved only the Start date, the change moves the End date too), or claims to fix it.
- Wait until every voter has returned before you write the synthesis, and write it once: it is your last message (in fix mode, the round 0 interim message) and stands on its own. Never end a turn while a voter runs, and never close with a note that points back at an earlier message ("the review above stands").

1. **Verdict**: start with the count ("2 to fix, 1 follow-up, 3 minor", or "Nothing to fix"), then one line: looks-good / fix-before-PR / needs-work, plus the single most important reason.
2. **`[BLOCKER]` & `[MAJOR]`**: deduplicated across disciplines, each with discipline tag, `file:line`, suggested fix, and whether the change introduces it or it is pre-existing.
3. **`[MINOR]`** and **`[PRE-EXISTING]`**: grouped, terse.
4. **Coverage note**: the depth and why, which reviewers ran, which were skipped and why, the votes on dropped findings.

**Routing.** Route a finding to "fix here" when the fix is small (tens of lines) and a human reviewer would raise it anyway; deferring it costs a review round. "Follow-up" is for work that needs its own design or crosses owners.

**Probe the fix that you suggest.** A suggested fix is a claim. Before you list it, run it on the cases next to the case that showed the bug. Run it in the scratch clone of the run-it pass, never in the working tree. Use a value below, at and above each limit that the fix adds. Let each side misbehave alone, then both together. If the fix ran on one example only, write "run on one case" next to it. If there is no scratch clone or the fix cannot run, write "unverified" next to it.

Deduplicate overlapping findings and resolve contradictions, flagging any unresolved. Output the synthesis as your final message (in fix mode, as the round 0 interim message). Modify code only if I explicitly ask afterward, or fix mode is on.

## Fix mode: `fix`, `rounds`, `push`

- `fix` (same as `fix:major`): after the review, fix every surviving `[BLOCKER]` and `[MAJOR]` routed "fix here". `fix:all`: those plus the surviving `[MINOR]`s (the `[MINOR]` cap still holds). `[PRE-EXISTING]` and follow-up findings are never fixed, only listed.
- `rounds:N`: how many re-reviews follow fixes. Default 3, ceiling 5 (a larger N runs 5; say so). `rounds:N` without `fix` means `fix`.
- `push`: push after the last round. Without it nothing is pushed.

Without `fix` the command stays read-only. With it, the working tree and local commits on the current branch are open to change; nothing on GitHub is.

**Before the first fix**, check: not a fork PR (Step 1), and HEAD is not on the base branch. When the working tree has uncommitted or untracked changes, ask once whether to commit them first as their own commit, so each round's delta holds only fixes. Never checkout, stash or reset on your own.

**The loop.** Round 0 is the review (Steps 1 to 3): write its synthesis as an interim message and carry on without waiting for me. Then for each round k = 1..N:

1. **Fix** the findings of the previous review at this round's level (below). Hand them to `n8n:autodev-implementer` with the fix rules below. It edits, you commit: one commit per round, its message naming the findings. Run the tests of the packages the fixes touched and keep the counts.
2. **Re-review** the round's delta (`git diff <previous round sha>..HEAD`): the lenses whose findings were fixed, the architecture lens when a fix added logic, the run-it pass only when a fix added runnable logic, 1 voter, no second opinion. The last round (k = N) asks one question only: did this fix break anything? It runs one fresh `general-purpose` agent with the delta and the round 0 findings, no lenses, no vote; it reports regressions with the line that shows them.

**Level.** Round 1 fixes at the level I chose. From round 2 on, a regression the fix caused and a `[BLOCKER]` or `[MAJOR]` on the fix code are always fixed. A `[MINOR]` is fixed (under `fix:all`) only when it sits on lines an earlier fix round added and changes what a user sees or gets. Test-strength findings ("this test would also pass if...", "assert more") and style are listed, not fixed, once the tests fail when the behaviour they name breaks. A `[MINOR]` or any finding on older code is a follow-up. This is what makes the loop stop: a re-review can always find another minor nearby, and stronger tests have no floor.

**Stop early** when a review leaves nothing at the next round's level (done), when the tests stay red after the implementer's 2 tries (report), or when a finding asks to undo an earlier round's fix or names a `file:line` an earlier round already fixed (it oscillates: stop and ask whether the approach is right).

**The loop ends on a review, never on a fix.** What the last re-review finds is reported, not fixed: a fix with no review after it is a half-fix.

**Fix rules.** The fix round is an unreviewed change of its own:
- A fix that changes behaviour (tightened validation, a new rejection, a changed default) is verified first, as "Probe the fix that you suggest" says, even when tagged `[MINOR]`.
- A new reject rule comes with accept-side tests for every documented legitimate shape of the value, not only the reject cases.
- When a finding shows two places that apply the same rule differently, make them share one helper instead of covering only the input the finding names.
- A re-review reads the fix diff only and is given every finding already raised: it repeats none and reopens no code the first pass read.

**Final report**, the last message: the round 0 verdict line; one line per round (found B/M/m, fixed, commit sha, test counts); what the last review left open, with tags; the follow-ups (pre-existing findings and findings on older code); pushed or not.
