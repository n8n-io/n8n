# Fence lease-dependent writes by locking the lease row

Date: 2026-11-30

Status: Active

Decision Owner: Core Application

Source: https://linear.app/n8n/issue/CAP-799

## Context

A consumer writes data that is correct only while its instance holds a lease. A holder can stop
past the expiry of its session and then continue. In that time, another instance can claim the
lease. The write of the old holder must then not commit.

## Decision

The lease fence runs inside the transaction of the consumer and locks the lease row. A write that
depends on the lease commits only while the instance holds the lease.

The main reason is correctness. A fence without a row lock lets a write commit after a newer
claim.

## Alternatives Considered

1. **Fence without a row lock.** A conditional insert would check the lease in the same statement
   as the write. We rejected it because it let a write commit after a newer claim when the holder
   froze past the expiry of its session. In benchmarks on Postgres 16 and 17, it failed in 50 of 52
   rounds that straddled the expiry. The locking fence failed in 0. The two fences had the same
   speed.
2. **Choose the fence for each lease kind.** We rejected it because the fence without a row lock
   was not faster, and two code paths would need tests.

## Consequences

1. The `isHeld` port of `@n8n/leases` does not change.
2. A stalled holder keeps the lease row locked. Database timeouts bound the transaction of the
   consumer. On Postgres before 17, a transaction that stays busy with many short statements is
   not bounded, so its lock can last until the transaction ends.
3. When several transactions lock one lease at the same time, Postgres makes MultiXact ids.
   Autovacuum must keep up with them. Monitor this.
4. On SQLite, the write transaction of the consumer holds the only write lock. The two fences behave
   the same there.

## Links

RFC: https://app.notion.com/p/4055b6e0c94f81bd8f96c22c386c778c

Documentation: https://linear.app/n8n/issue/CAP-797

Related ADRs: ADR-20261119-keep-a-lease-valid-while-the-session-of-its-holder-is-valid
