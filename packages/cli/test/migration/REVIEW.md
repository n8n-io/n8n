# Migration integration tests

Applies to: migration tests in this directory. Check the data and schema on
each engine that runs the migration. For common migrations, check both
Postgres and SQLite. Do not apply the unit test ban on real databases.

- Flag a test that depends on state from another test. Each case must work
  on its own.
- Flag a data migration test that starts with the new schema or tests only
  clean rows. Use `initDbUpToMigration`, seed relevant old data (such as nulls,
  retired values or malformed JSON), then use `runSingleMigration`. Check the
  resulting values, not just that the migration completed.
- For a SQLite table rebuild with incoming foreign keys, flag a test that
  does not seed child rows and verify that they survive the rebuild.
- For a schema change, flag assertions that check only row values. Check the
  changed type, constraint or index and what rollback removes or restores.
- For a reversible migration, flag a rollback test that skips
  `undoLastSingleMigration`, does not check the restored state, or does not
  run `up()` again. Do not require rollback for an irreversible migration.
