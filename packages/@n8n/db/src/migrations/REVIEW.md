# Database migrations

Applies to: migrations in `common/`, `postgresdb/` and `sqlite/`. Check both
Postgres and SQLite for a common migration. Do not repeat code-health findings
or ask for generated migration indexes.

## Necessity and schema

- Flag an edit that changes the result of a merged migration. Databases that
  already ran it will not run it again. Ask for a new migration instead.
  Leave guards and logging alone if they do not change the result.
- Flag unrelated changes in one migration, duplicate storage, or a backfill
  that the application can avoid by computing the value on read. Check the
  read pattern before you question a stored copy.
- Compare the migration with the entity in `packages/@n8n/db/src/entities/`.
  Flag differences in types, nullability, defaults, indexes or foreign keys.
  If you cannot check the entity, do not assume a mismatch.
- Flag a missing primary key, incompatible join types, a missing foreign key
  or delete action, or a missing check on a fixed set of values. Check that
  defaults fit existing rows and that types preserve the values. For example,
  a floating-point version can lose precision.
- Flag a type that is wider or less specific than the value needs. Use a numeric
  type for numbers and byte counts, `uuid` for UUIDs, `json` for structured
  data and `text` for unbounded user strings. Do not use `varchar` for these.

## Upgrades and rollback

- Flag a drop or a new `NOT NULL` constraint while an older instance can still
  read or write the old schema during a rolling upgrade. Do not require a
  staged change or a copy of old rows for a table that never shipped.
- Flag deletion without a recovery copy or a table copy that discards the
  source before it verifies the row count.
- Check how the migration handles unexpected nulls, retired enum values,
  malformed JSON and valid JSON with the wrong shape. Flag a backfill that
  grants more access or changes behavior when the old value is ambiguous.
- Flag a failed precondition that lets the migration report success, a loop
  that can run forever, or a partial failure that makes a retry unsafe.
- Flag a reversible migration that overwrites data it needs for `down()`.
  Use `IrreversibleMigration` only if `up()` destroys data needed for rollback
  and the migration explains why. It blocks `db:revert`. Do not require it
  for documented loss of new fields or values outside the old type's range
  during rollback.
- Flag a data migration without an integration test in
  `packages/cli/test/migration/` for each engine that runs the migration.
  Require rollback coverage for reversible data migrations. A missing test
  for a schema-only change is not a blocker.

## Database compatibility

- Check the DSL implementation before you report a difference. Flag SQL that
  produces the wrong result on one engine, for example because of identifier
  quoting, boolean values, length limits, JSON or timestamp conversions.
  Flag hand-quoted column and constraint names. Use `escape.columnName()`.
- Check incoming `ON DELETE CASCADE` and `ON DELETE SET NULL` foreign keys before
  a SQLite table rebuild in `up()` or `down()`. The DSL helpers `addColumns`,
  `dropColumns`, `addNotNull`, `dropNotNull`, `addEnumCheck`, `dropEnumCheck`,
  `addForeignKey` and `dropForeignKey` rebuild the table. Dropping the original
  can delete child rows or clear their references. `recreatesOnSqlite: true` only
  acknowledges the rebuild, and the foreign key helpers do not ask for it. Flag
  a rebuild without protection for these foreign keys. A SQLite subclass with
  `withFKsDisabled = true as const` or a supported `ALTER TABLE ADD COLUMN`
  that avoids the rebuild prevents this loss.

## Performance

- Flag unbounded reads into Node.js, data retained across all batches, or
  row-by-row writes that one SQL statement can replace.
- `runInBatches` uses offsets. Flag an order without a unique tie-breaker or
  writes that change the order or membership of the result set. Later batches
  can skip rows or process them twice.
- On large or frequently written tables such as `execution_entity`, flag
  rewrites, long locks, full scans of JSON, large blob columns or an index
  build with no measured duration. A nullable column without a backfill is
  cheap on Postgres. On SQLite, check whether the operation rebuilds the table.
- Search for queries that use the indexed columns. Flag an index with no
  matching query, one that duplicates a unique constraint, or a standalone
  boolean index with no selective query. Do not reject a partial index just
  because its predicate uses a boolean.
