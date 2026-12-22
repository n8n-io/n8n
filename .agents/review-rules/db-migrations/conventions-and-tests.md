# Migration conventions and tests

Applies to: `packages/@n8n/db/src/migrations/**`, `packages/cli/test/migration/**`.

`@n8n/code-health` (`migration-conventions`, `migration-timestamp`) already
fails CI on value imports, unescaped table names, `queryRunner.query`/`.manager`,
`console.*`, deprecated `.timestamp`/`.autoGenerate`, timestamp/class mismatch,
empty `down()`, duplicate SQLite rebuilds, and missing `ORDER BY` on
`runInBatches`. Do not repeat those.

Flag:
- hand-written quoted column identifiers or constraint names (use `escape.columnName()`);
- an 80-line `up()` that needs named private methods.

## Tests

A data migration needs an integration test (`initDbUpToMigration`,
`runSingleMigration`, both engines, `down()`, dirty rows). For schema-only
migrations, a missing test is informational.

In a test, flag:
- state shared between `it` blocks;
- a rollback with no `undoLastSingleMigration()`, or no second `up()` after it;
- value checks with no schema check (column type, FK count, what `down()` removes);
- a SQLite rebuild with no seeded rows in tables that reference it.

Migration index files are gitignored; never ask for them. Schema changes need
regenerated docs in `docs/generated/`.
