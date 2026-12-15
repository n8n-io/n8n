---
name: data-source-schemas
description: >-
  Load before you write SQL, a filter or a field mapping that names tables,
  columns or fields in the user's database, warehouse or table app (for example
  BigQuery, Postgres, MongoDB, Airtable), when the user did not give those
  names. Also load before the first live run of a workflow whose query still
  contains guessed names, and before you build an Agent that queries such a
  data source.
---

# Data Source Schemas

Table, column and field names in a user's database, warehouse or base are in no
n8n source. A node definition describes the node, not the user's data. A
guessed name such as `created_at` looks correct and fails on the first real run.

User-visible text stays in the user's conversation language. Not for n8n Data
Tables: use `data-table-manager`.

## Where a name comes from

Use the first step that applies:

1. **The user.** A name the user gave is a fact. Keep it exactly as written.
2. **The node's live lookups.** When the node has a table, column or field
   picker and a credential is connected, run `get_node_parameter_options`
   through `call_tool`.
3. **A schema read.** When a credential is connected, run the schema read for
   that data source (see the table below) with `execute_node` through
   `call_tool`, on the same node type and credential that the workflow will
   use. Do this before the first build.
4. **A labelled guess.** Use a guess only when steps 1 to 3 are not possible.
   Then follow [When you cannot read the schema](#when-you-cannot-read-the-schema).

Do not ask the user to list column names before you try steps 2 and 3. Do not
stop the build to ask for them.

## Schema reads

| Data source | Read the columns with |
| --- | --- |
| BigQuery | `SELECT table_name, column_name, data_type FROM <dataset>.INFORMATION_SCHEMA.COLUMNS WHERE table_name IN (...)`. Put the project before the dataset when it is not the default project, in backticks |
| Postgres | `SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_name IN (...)`. Write the names in lower case, unless the table has a quoted name |
| MySQL | The Postgres query, with `AND table_schema = DATABASE()` |
| Microsoft SQL | `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME IN (...)` |
| Snowflake | `SELECT table_schema, table_name, column_name, data_type FROM <database>.INFORMATION_SCHEMA.COLUMNS WHERE table_name IN (...)`. Write the names in upper case, unless the table has a quoted name |
| Oracle | `SELECT owner, table_name, column_name, data_type FROM ALL_TAB_COLUMNS WHERE table_name IN (...)`. Write the names in upper case, unless the table has a quoted name |
| MongoDB | An aggregate that returns keys and types only: `[{"$limit":20},{"$project":{"f":{"$objectToArray":"$$ROOT"}}},{"$unwind":"$f"},{"$group":{"_id":"$f.k","types":{"$addToSet":{"$type":"$f.v"}}}}]` |
| Airtable, Supabase, Baserow, NocoDB | The node's table and field lookups (step 2) |

Rules for the read:

- Run only read queries. Never change data to learn a schema.
- Read all the tables that the workflow needs in one query when the data source
  allows it. When a schema read covers only one dataset or database, run one
  read for each.
- Read names and types, not rows. Do not use `SELECT *` to learn columns: it
  puts the user's row values in the conversation, and BigQuery can bill a full
  table scan for it.
- Read the values of a column only when its type does not give the format that
  the query needs, such as a date that is stored as text. Read that one column
  and a few rows. Never read a column that can hold personal data.
- Do not ask the user before the read. `execute_node` shows the approval card
  when one is required.

## Use what you read

- Copy names exactly, with their case. Quote a name that needs quotes in that
  SQL dialect.
- Check the type before you do date arithmetic, a numeric comparison or a join.
- When a name that the user gave is not in the schema, tell the user and show
  the closest names.
- When no column clearly matches what the user asked for, show the candidate
  columns and ask the user which one to use. You can ask this before the build,
  because the choice changes the result.

## When you cannot read the schema

This applies when no credential is connected, when the read fails, or when the
user declines the read. Build with your best guess. Keep the guessed name in
the query: do not replace the query with `placeholder()`. Add these points to
the message that delivers the build:

1. You could not read the names, and the reason: no credential is connected,
   the read failed (give the error), or the user declined the read.
2. Each guessed table, column or field name and what you use it for. Do not
   list names that the user gave.
3. A wrong name makes the query fail when it runs.
4. You can read the real names when the credential is connected or works again.

Never write that a name is confirmed unless a lookup or a schema read returned
it. A simulated verification does not check names, so do not call a workflow
with guessed names verified or working.

## When you build an Agent

An Agent writes its query at run time, so the Agent reads the schema itself.

- Tell the Agent in its instructions to run the schema read for its data source
  before it writes a query.
- Do not read the schema yourself during the build, and do not ask the user for
  names.
- Never write guessed names into the instructions as facts.

## After the user connects a credential

When a credential becomes available later in the conversation and the query
still contains guessed names, read the schema first. Correct the query and
build again. Only then run the workflow or call it ready.
