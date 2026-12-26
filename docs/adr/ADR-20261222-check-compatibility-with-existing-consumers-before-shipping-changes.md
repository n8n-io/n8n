# Check compatibility with existing consumers before shipping changes

Date: 2026-12-22

Status: Active

Decision Owner: Developer Platform

Source: https://github.com/n8n-io/n8n/pull/39401

## Context

A change can pass every test in a pull request and still break an existing workflow.

Consider a few examples:

- We remove an OAuth scope because a node no longer appears to need it. A user reconnects their
  credential and an existing workflow loses a permission it relies on.
- We change a node's default operation. Saved workflows that rely on the previous default now
  behave differently.
- We update a service and its SDK together. Their tests pass, but an older version of n8n still
  uses the previous SDK.
- We publish an updated catalog of AI models. The latest editor can read it, but an older
  installation cannot.

In each case, we test what we change. We do not test what still depends on it.

## Decision

When we change a shared contract, we check that its supported consumers can continue to use it.

The team responsible for the contract answers three questions:

1. **Who depends on this?**
2. **What behaviour do they rely on?**
3. **How do we know this change preserves it?**

The answers determine what we test and what we compare against.

For OAuth scopes, we might compare the generated credential metadata with the last supported
release. For a service, we might run the same behavioural tests against different versions of
its client.

We run these checks as early as practical, when the information they need is available.
An incompatible change requires a migration, a new contract version or an explicit decision to
accept the break.

If a check cannot run, for example because a release artefact is unavailable, we make that
failure visible. We can use a suitable fallback or defer verification to a mandatory check
before publication.

**We do not treat a check that could not run as a check that passed.**

## Alternatives Considered

**Rely on the existing test suite.** The implementation and its tests could change together.
Neither would necessarily represent what existing consumers expect.

**Always compare against the base branch.** We could miss a break if the code on the base
branch differs from what customers run.

**Standardise on one contract testing framework.** One framework would have to support different
checks, from comparing OAuth scopes to verifying how a service handles cancellation. These
checks do not need the same solution.

**Check only at release time.** We would discover problems later, when they cost more to fix.
Some contracts also change independently of an n8n release.

## Consequences

- Teams maintain the compatibility checks for the contracts they own.
- Each check has a reproducible reference for the behaviour it protects.
- Teams can use the tools and infrastructure that best suit their contract.
- Changes to that reference need the same scrutiny as changes to the implementation.
- Some changes require additional verification before publication.

## Links

RFC: -

Documentation: -

Related ADRs: -
