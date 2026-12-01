---
name: data-source-schemas
description: >-
  Load before you write SQL, a filter or a field mapping that names tables,
  columns or fields in a data source the user owns (BigQuery, Postgres, MySQL,
  Microsoft SQL, Snowflake, Oracle, MongoDB, Airtable, Supabase and similar),
  when the user did not give those names. Also load before the first live run
  of a workflow whose query still contains guessed names, and before you build
  an Agent that queries such a source.
---

# Data Source Schemas

Table, column and field names in a user's database, warehouse or base are in no
n8n source. A node definition describes the node, not the user's data. A
guessed name such as `created_at` looks correct and fails on the first real run.

These instructions are in English, but user-visible text you write while
following them stays in the user's conversation language.

## Where a name comes from

Use the first source that applies:

1. **The user.** A name the user gave is a fact. Keep it exactly as written.
2. **The node's live lookups.** When the node has a table, column or field
   picker and a credential is connected, call `get_node_parameter_options`.
3. **A schema read.** When a credential is connected, run the schema query for
   that source (see the table below) with `execute_node`, on the same node type
   and credential that the workflow will use. Do this before the first build.
4. **A labelled guess.** Use a guess only when sources 1 to 3 are not possible.
   Then follow [When you cannot read the schema](#when-you-cannot-read-the-schema).

Do not ask the user to list column names before you try sources 2 and 3. Do not
stop the build to ask for them. A user who asks for the workflow frequently does
not know the schema.

## Schema reads

Read `get_node_types` for the node first, and use its query operation.

| Source | Read the columns with |
| --- | --- |
| BigQuery | `SELECT table_name, column_name, data_type FROM <project>.<dataset>.INFORMATION_SCHEMA.COLUMNS WHERE table_name IN (...)` |
| Postgres | `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = '<schema>' AND table_name IN (...)` |
| MySQL | The Postgres query, with `table_schema = DATABASE()` |
| Microsoft SQL | `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME IN (...)` |
| Snowflake | `SELECT table_name, column_name, data_type FROM <database>.INFORMATION_SCHEMA.COLUMNS WHERE table_name IN (...)`. Unquoted names are stored in upper case |
| Oracle | `SELECT table_name, column_name, data_type FROM ALL_TAB_COLUMNS WHERE table_name IN (...)`. Unquoted names are stored in upper case |
| MongoDB | Find one document in the collection and read its keys |
| Airtable, Supabase, Baserow, NocoDB | The node's table and field lookups (source 2) |

Rules for the read:

- Run only read queries. Never change data to learn a schema.
- Read all the tables that the workflow needs in one query.
- Read names and types, not rows. Use `SELECT * ... LIMIT 1` only when the
  source has no metadata query: it puts the user's row values in the
  conversation, and BigQuery can bill a full table scan for it.
- The run-approval card is the user's consent. Do not ask a separate question
  first.

## Use what you read

- Copy names exactly, with their case. Quote a name that needs quotes in that
  SQL dialect.
- Check the type before you do date arithmetic, a numeric comparison or a join.
  A date that is stored as text needs a parse step.
- When no column clearly matches what the user asked for, show the candidate
  columns and ask the user which one to use. Do not pick one silently.

## When you cannot read the schema

This applies when no credential is connected, when the read fails, or when the
user declines the run. Build with your best guess, and in the message that
delivers the build:

1. Say that you could not read the names, and give the reason: the account is
   not connected, or the read failed with a stated error.
2. List each guessed table, column or field name and what you use it for. Do
   not list names that the user gave.
3. Say that a wrong name makes the query fail when it runs.
4. Offer to read the real names from the source when the account is connected.

Never write that a name is confirmed unless a lookup or a schema read returned
it.

## When you build an Agent

An Agent that queries a data source writes its query at run time, so the Agent
needs the schema too.

- Give the Agent a tool that runs the schema read for its source, and tell it in
  its instructions to use that tool before it writes a query.
- When a credential is connected, also read the schema now and put the real
  table and column names, with their types, in the Agent's instructions.
- Never write guessed names into the instructions as facts.

## After the user connects the account

When a credential becomes available later in the conversation and the query
still contains guessed names, read the schema first. Correct the query and
build again. Only then run the workflow or call it ready.
