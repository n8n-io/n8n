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

No PR required. Determine the base ref: if `$ARGUMENTS` names one, use it; otherwise detect the default branch.

```bash
base="$ARGUMENTS"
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

## Step 3 — Synthesize

1. **Verdict** — one line: looks-good / fix-before-PR / needs-work, plus the single most important reason.
2. **`[BLOCKER]` & `[MAJOR]`** — deduplicated across disciplines, each with discipline tag, `file:line`, and suggested fix.
3. **`[MINOR]`** — grouped, terse.
4. **Coverage note** — which reviewers ran, which were skipped and why.

**Routing.** Route a finding to "fix here" when the fix is small (tens of lines) and a human reviewer would raise it anyway; deferring it costs a review round. "Follow-up" is for work that needs its own design or crosses owners.

**Probe the fix that you suggest.** A suggested fix is a claim. Before you list it, run it on the cases next to the case that showed the bug. Run it in the scratch clone of the run-it pass, never in the working tree. Use a value below, at and above each limit that the fix adds. Let each side misbehave alone, then both together. If the fix ran on one example only, write "run on one case" next to it. If there is no scratch clone or the fix cannot run, write "unverified" next to it.

Deduplicate overlapping findings and resolve contradictions, flagging any unresolved. Output the synthesis as your final message. Modify code only if I explicitly ask afterward.
