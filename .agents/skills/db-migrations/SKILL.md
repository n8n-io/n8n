---
name: n8n:db-migrations
description: >-
  Authors n8n database migrations. Use when creating or modifying files under
  packages/@n8n/db/src/migrations/, when the user asks to add a column, table,
  index, foreign key, or backfill, or when the user mentions DB migrations or
  TypeORM migrations.
---

# Authoring Database Migrations

Source of truth for types and helpers (read these directly — do not rely on copied tables):
- `packages/@n8n/db/src/migrations/migration-types.ts` (`MigrationContext`, `ReversibleMigration`, `IrreversibleMigration`)
- `packages/@n8n/db/src/migrations/dsl/` (`column()`, `schemaBuilder`, `escape`)
- `packages/@n8n/backend-test-utils/MIGRATION_TESTING.md` (migration test helpers)

Mechanical rules enforced in CI by `@n8n/code-health` (`migration-conventions`, `migration-timestamp`, `migration-backport`):
strict timestamp ordering & class-suffix match, no entity/app value imports, `escape.tableName()` in raw SQL, no `queryRunner.query`/`manager`/`console.*`/`uuid_generate_v4()`, no deprecated `.timestamp`/`.autoGenerate`, no `.notNull.primary`, no `.notNull` + `SET NULL`, `.comment()` on `.withEnumCheck()`, `ORDER BY` on `runInBatches`, Postgres 63-char index-name budget, non-empty `down()` on `ReversibleMigration`, single SQLite rebuild per table, no `_entity` suffix on new tables, no dialect-specific SQL in `common/`.

## Commands

- Scaffold: `pnpm --filter @n8n/db migration:new <MigrationName>` (common) or pass dialect directory.
- Regenerate schema docs after schema changes: `pnpm db:schema:docs` (CI verifies with `pnpm db:schema:check`).
- Migration index files are gitignored — never hand-edit or commit them.

## Irreducible Judgment Rules

### 1. Necessity & Rolling Deploy Safety
- Never edit a migration already on `master`; write a new additive migration.
- **Expand-contract (2-release rule):** never drop a column or add `NOT NULL` in the same release that changes application writers. Release 1 adds nullable column / stops reading old column; Release 2 backfills + constrains / drops. (Skip only for unreleased tables/columns.)
- Prefer read-time defaults in application code over expensive table-wide backfills when possible.

### 2. Schema & Primary Keys
- Choose primary key type deliberately (`int` auto-increment vs UUIDv7 vs domain string) and match adjacent tables in the same domain.
- Use `timestampTimezone()` or `timestampNoTimezone()` (never deprecated `.timestamp()`).
- Use the narrowest accurate type (`uuid` not `varchar(36)`, numeric not `varchar`, `json` for structured data, `text` for unbounded strings).
- Always specify explicit `onDelete` on foreign keys and ensure column types, nullability, defaults, indexes, and FKs match the TypeORM `@Entity` definition.
- Justify every new index with an actual query; avoid standalone indexes on booleans unless partial (`WHERE`).

### 3. SQLite Table-Rebuild CASCADE Trap (Critical)
- `addColumns`, `dropColumns`, `addNotNull`, `dropNotNull`, `addEnumCheck`, and `dropEnumCheck` recreate the table on SQLite (`DROP` + `RENAME`) and require `{ recreatesOnSqlite: true }`.
- **If any other table has an incoming `ON DELETE CASCADE` foreign key to the target table, SQLite's `DROP TABLE` deletes all child rows.**
- Fix: either use a `sqlite/` override class with `withFKsDisabled = true as const`, or for adding a simple nullable/defaulted column use raw `ALTER TABLE ${escape.tableName('...')} ADD COLUMN ...` on SQLite (also avoids rewriting busy tables).

### 4. Data Safety & Backfills
- Backfills must be **idempotent** and safe to retry after partial failure.
- When legacy data is ambiguous or `NULL`, choose the **fail-safe** (more restrictive / previous) value.
- Defensive parsing: wrap `JSON.parse` in `try/catch`, check `Array.isArray(...)` and property existence, and tolerate dirty/legacy rows.
- In `runInBatches`, `ORDER BY` a unique column and never filter `WHERE` on the same column the batch updates (offset-skip bug).
- On busy core tables (`execution_entity`, `execution_data`, `workflow_entity`, `credentials_entity`, `insights_raw`, `insights_by_period`), avoid full-table rewrites and measure index build time on representative data.
- For `IrreversibleMigration`, document why rollback is impossible.

### 5. Migration Tests
- Required for any data migration (`packages/cli/test/migration/`): use `initDbUpToMigration`, `runSingleMigration`, `undoLastSingleMigration`, then a second `runSingleMigration` (idempotent re-apply).
- Cover dirty/null rows, assert schema shape (column type, nullability, FKs, what `down()` removes), seed child rows for SQLite rebuilds, and keep each `it` block isolated.
