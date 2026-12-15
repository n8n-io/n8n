---
name: n8n:db-migrations
description: >-
  Authors n8n database migrations. Use when creating or modifying files under
  packages/@n8n/db/src/migrations/, when the user asks to add a column, table,
  index, foreign key, or backfill, or when the user mentions DB migrations or
  TypeORM migrations.
---

# Authoring Database Migrations

Source of truth for types and helpers (read directly — do not rely on copied tables):
- `packages/@n8n/db/src/migrations/migration-types.ts` (`MigrationContext`, `ReversibleMigration`, `IrreversibleMigration`)
- `packages/@n8n/db/src/migrations/dsl/` (`column()`, `schemaBuilder`, `escape`)
- `packages/@n8n/backend-test-utils/MIGRATION_TESTING.md` (migration test helpers)

Mechanical rules enforced in CI by `@n8n/code-health` (`migration-conventions`, `migration-timestamp`, `migration-backport`):
strict timestamp ordering & class-suffix match, no app/entity value imports, `escape.tableName()` in raw SQL, no `queryRunner.query`/`manager`/`console.*`/`uuid_generate_v4()`, no deprecated `.timestamp`/`.autoGenerate`, no `.notNull.primary`, no `.notNull` + `ON DELETE SET NULL`, `.comment()` on `.withEnumCheck()`, `ORDER BY` on `runInBatches`, Postgres 63-char index-name budget, non-empty `down()` on `ReversibleMigration`, single SQLite rebuild per table, no `_entity` suffix on new persistent tables, and no unguarded Postgres/SQLite-only SQL (`ALTER COLUMN ... TYPE`, `gen_random_uuid()`, `INSERT OR REPLACE`) in `common/` (dialect branching with `if (isPostgres)` / `isSqlite` is allowed).

## Commands

- Scaffold: `pnpm --filter @n8n/db migration:new <MigrationName>` (common) or pass dialect directory.
- Regenerate schema docs after schema changes: `pnpm db:schema:docs` (CI verifies with `pnpm db:schema:check`).
- Migration index files are gitignored — never hand-edit or commit them.

## Irreducible Judgment Rules

### Rolling Deploy Safety (Expand-Contract)
- Never edit a migration already on `master`; write a new additive migration.
- **Expand-contract:** never drop an old column or add `NOT NULL` in the same release that changes application writers. Release 1 adds the nullable column and dual-writes while keeping fallback reads of the old column; backfill existing rows and wait until no previous-release writers remain before switching readers exclusively and constraining or dropping the old column in a later release. (Skip only for unreleased tables/columns.)
- Prefer read-time defaults in application code over expensive table-wide backfills when possible.

### Primary Keys
- Choose primary key type deliberately (`int` auto-increment vs UUIDv7 vs domain string) and match adjacent tables in the same domain. Never chain `.notNull` with `.primary`.

### Never import entities as values
- Entities change over time; historical migrations must not break. Copy row shapes or use `import type` only.

### Always escape identifiers
- Use `escape.tableName()` and `escape.columnName()` in raw SQL so `DB_TABLE_PREFIX` and quoting work on both PostgreSQL and SQLite.

### Constrain enum-like strings
- Add `.withEnumCheck([...])` and `.comment('...')` to closed-set string columns; use `timestampTimezone()` or `timestampNoTimezone()`, the narrowest accurate type (`uuid`, numeric, `json`, `text`), explicit `onDelete` on foreign keys, and keep `@Entity` definitions in parity.

### Index Management
- Justify every new index with an actual query; avoid standalone indexes on booleans unless partial (`WHERE`). Pass an explicit custom index name when `IDX_<table>_<cols>` plus prefix exceeds Postgres's 63-character limit, and reuse that exact name in `down()` and `@Index`.

### SQLite Table Recreation Risk
- `addColumns`, `dropColumns`, `addNotNull`, `dropNotNull`, `addEnumCheck`, and `dropEnumCheck` recreate the table on SQLite (`DROP` + `RENAME`) and require `{ recreatesOnSqlite: true }`.
- **If any other table has an incoming `ON DELETE CASCADE` foreign key to the target table, SQLite's `DROP TABLE` deletes all child rows.**
- Fix: add a `sqlite/` override class with `withFKsDisabled = true as const`, or for adding a simple nullable/defaulted column use raw `ALTER TABLE ${escape.tableName('...')} ADD COLUMN ...` on SQLite (also avoids rewriting busy tables).

### Use Batch Operations
- Backfills must be **idempotent**, safe to retry after partial failure, and choose the **fail-safe** (more restrictive / previous) value when legacy data is ambiguous or `NULL`.
- Wrap `JSON.parse` in `try/catch`, check `Array.isArray(...)` and property existence, and tolerate dirty rows.
- In `runInBatches`, `ORDER BY` a unique column and never filter `WHERE` on the column the batch updates (offset-skip bug).
- On busy core tables (`execution_entity`, `execution_data`, `workflow_entity`, `credentials_entity`, `insights_raw`, `insights_by_period`), avoid full-table rewrites and measure index build time on representative data.
- For `IrreversibleMigration`, document why rollback is impossible.

### Migration Tests
- Required for any data migration (`packages/cli/test/migration/`): use `initDbUpToMigration`, `runSingleMigration`, `undoLastSingleMigration`, then a second `runSingleMigration` (idempotent re-apply).
- Cover dirty/null rows, assert schema shape (column type, nullability, FKs, what `down()` removes), seed child rows for SQLite rebuilds, and keep each `it` block isolated.
