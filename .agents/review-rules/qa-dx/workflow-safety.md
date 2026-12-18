# GitHub Actions safety

Applies to: `.github/workflows/**`, `.github/actions/**`, `.poutine.yml`.

Poutine and `@n8n/code-health` (`workflow-pr-target-safety`,
`workflow-permissions`) already fail CI on `pull_request_target`, unpinned
action SHAs, missing top-level `permissions:` on new workflows, and
`continue-on-error: true` on required `ci-filter` validate gates/upstream jobs.
Do not repeat those.

Flag:
- new entries in `.poutine.yml`'s `skip:` block or `.github/poutine-rules/`
  exceptions without security review and a comment explaining why it is a false
  positive;
- a job removed from a required-checks `needs:` list without explanation, or an
  `if:` condition on a required job that can silently skip it;
- a new directory/package missing from an existing `ci-filter` path filter;
- widening job `permissions` beyond what its steps use, or a caller job granting
  less than a reusable workflow declares.
