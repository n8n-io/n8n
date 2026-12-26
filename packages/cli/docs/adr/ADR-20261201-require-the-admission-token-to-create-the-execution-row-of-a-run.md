# Require the admission token to create the execution row of a run

Date: 2026-12-01

Status: Active

Decision Owner: Governance & Observability

Source: https://linear.app/n8n/issue/GOV-329

## Context

The `executionAdmission` policy point decides if a run can start. Execution limits use it to refuse
a run when a project is over its limit. The point must run before the execution row exists,
because a refused run gets no row, no queue job, and no worker slot.

Many paths start a run: the editor, webhooks, triggers, polls, sub-workflows, retries, the CLI,
and the public API. They reach three row writes. Nothing proves that a path called the point
before it wrote the row. A new start path that forgets the call starts runs that no limit can
refuse, and no test fails.

Workflow and credential saves already solve the same problem with a seal: the write needs a
`PolicyCleared` token, and the writer asserts it.

## Decision

The execution row of a new run is sealed with the `executionAdmission` token. A row write for a
run that starts needs a token that the point minted for the same workflow. Without one, the write
fails and no row exists.

The seal covers only rows that start a run. Two other cases need no token:

- A resume or a claim continues a run that already has a row. It inserts no row.
- A row that records a failure without a run, for example a run refused before it started, is
  not a start.

Each case has its own named method, so a call site states which case it is. The point always
returns a token, even with no check registered, so the seal does not depend on the feature.

## Alternatives Considered

**A test that lists every start path.** We rejected it because a list only covers the paths that
someone remembered. A new path that no one added to the list passes the test.

**One write method with a flag for the case.** We rejected it for two reasons. A call site would
not show at a glance which case it is. A lint rule could not tell the cases apart by name.

**Admission inside the row write.** The writer would call the point itself. We rejected it because
a refused run must not reach the `workflow.preExecute` hook, which runs before the write.

## Consequences

- The sealed row write takes the token as a required argument, so a start path that skips the
  point does not compile. A forged token, a token for another workflow, or a workflow snapshot that
  names another workflow fails at run time.
- A lint rule reports a direct insert into the execution table outside the sealed writer.
- The token-free methods are open by name only. A start path that calls one of them by mistake
  escapes the seal. Code review must catch it.
- A token is not consumed. One token can create more than one row for the same workflow, as with
  the save seals.
- Every new run calls the enforcement service once, also when no check is registered. That call
  does no database read.
- Engine v2 runs and agent runs have no sealed row yet. They need the same seal when they call the
  point.

## Links

RFC: https://app.notion.com/p/dcc5b6e0c94f834295d301724c58b0a3

Documentation: packages/cli/src/modules/policy-infrastructure/README.md

Related ADRs: ADR-20261022-count-executions-in-one-ledger-with-a-summary-table-for-each-feature
