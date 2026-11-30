# Add a leaf package for lease contracts that depends only on @n8n/errors

Date: 2026-11-30

Status: Active

Decision Owner: Core Application

Source: https://linear.app/n8n/issue/CAP-784

Supersedes: ADR-20261113-add-a-dependency-free-leaf-package-for-lease-contracts

## Context

A lease gives one resource, such as the trigger of a published workflow, to exactly one main in a
cluster, with no leader. Two sides use leases. A consumer says which leases it wants and holds the
ones that this main gets. A backend decides which main holds each lease. The two sides live in
different places and change at different times, so they need a shared contract that belongs to
neither of them.

A fence check runs inside a transaction of the consumer, so the contract must carry a transaction
handle. In the cli, business logic passes its transaction as an `OperationContext`.

When a lease error puts a value in its message, Sentry reports one error class as many issues. So
the messages must stay fixed, and the values must still reach Sentry.

`@n8n/errors` is the shared base for errors and has one runtime dependency, `callsites`. It is the
only non-deprecated route for the `extra` and `level` of an error to reach Sentry.

## Decision

Add `@n8n/leases`, a leaf package that holds only the lease contracts: the lease types, the
`LeaseProvider` port that a backend implements, and the lease errors. Consumers and backends
depend on this package, not on each other.

The only runtime dependency of the package is `@n8n/errors`. Its source imports only its own files
and `@n8n/errors`. Its errors extend the base errors of `@n8n/errors`.

The main reasons are as follows. Consumers and backends can change independently of each other.
The base errors are the only non-deprecated route for `extra` and `level` to reach Sentry. The
dependency does not couple consumers and backends to each other.

## Alternatives Considered

1. **Contracts typed on the `OperationContext` of `@n8n/db`.** We rejected it because the package
   would then depend on the persistence layer. Every consumer and every test would load that
   layer. A backend on a different store could not implement the port.
2. **Contracts inside the cli lease backend.** We rejected it because consumers would import the
   backend to get the types. A change to the backend would then reach every consumer.
3. **Plain `Error` classes with readonly properties.** We rejected it because the values of the
   properties would never reach Sentry events.
4. **An `ErrorReporter` that reads `extra` from any error by its shape.** We rejected it because it
   would widen the reporter contract of core for one package.

## Consequences

1. The package cannot name the transaction type of the consumer. Every type that touches a
   transaction takes the handle as the type parameter `TTransaction`, and the package never looks
   inside it. The cli binds `TTransaction` to its `OperationContext`.
2. A consumer and a backend must agree on one `TTransaction` type. The compiler checks that they
   agree.
3. The package cannot hold logic that needs a database. That logic lives in the backend.
4. A test of the package checks that its manifest lists only `@n8n/errors` as a dependency and
   that its source imports only its own files and `@n8n/errors`. Any other dependency needs its
   own record.
5. The public types of the lease errors refer to the types of `@sentry/node` through
   `@n8n/errors`. A type check of the package outside this repository must resolve
   `@sentry/node`.

## Links

RFC: https://app.notion.com/p/4055b6e0c94f81bd8f96c22c386c778c

Documentation: https://app.notion.com/p/4165b6e0c94f81b1a074da1a750f16d3

Related ADRs: ADR-20261117-register-lease-kinds-and-report-changes-through-lease-service
