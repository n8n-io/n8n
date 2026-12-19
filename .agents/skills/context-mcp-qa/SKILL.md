---
name: n8n:context-mcp-qa
description: >-
  Runs a live exploratory QA sweep of the instance MCP server (`/mcp-server/http`)
  against a disposable n8n built from the current checkout, using a real MCP
  client plus bare HTTP requests for negative cases. Works from a described
  scenario, a tool or area to probe, or a code change. Use when the user asks to
  QA, smoke test or exploratory test the MCP server or an MCP tool, or when a
  change touches MCP tools, the MCP transport, MCP settings or the MCP OAuth
  server. Needs a built checkout and the Node version from `package.json`.
---

# MCP exploratory QA

Unit tests show a tool does what its author expected. This sweep shows what a
client meets on a running instance: handshake, auth, real executions, the
`outputSchema` contract and whatever lands in the server log. It reports; it
does not change product code.

## Prerequisites

- A built checkout: `pnpm agent:setup install` then `pnpm agent:setup build`.
- Node as in `package.json` `engines`. If the default `node` is older, call the
  scripts with a newer binary (CI runners keep them in
  `/opt/hostedtoolcache/node/`). The harness says so when the version is wrong.

## The harness

`scripts/harness.mjs` does the plumbing, so scenario scripts hold scenarios
only. Do not rewrite it inline.

| Export | Use |
| --- | --- |
| `startInstance({ env, enableMcp })` | Boots n8n on a free port with its own SQLite folder, signs up an owner, turns MCP on. Gives `rest()`, `createWorkflow()`, `setMcpAccess()`, `logs()`, `stop()`. |
| `connectClient(instance, { token })` | A real MCP client (the SDK in `packages/cli`). Does the handshake; rejects results that break a tool's `outputSchema`. |
| `rawMcp(instance, request)` | One bare HTTP request, for what a compliant client cannot send. |
| `modernRequest(method, params)` | A well-formed request in the newest protocol revision, to pass to `rawMcp`. The SDK client negotiates an older one. |
| `mintOAuthToken(instance, scopes)` | A scoped OAuth token through registration, PKCE and consent. |
| `schemaErrors(schema, data)` | Strict check of any payload against a schema. |
| `suspiciousLogLines(instance)` | Server-side faults no response showed. |
| `createReport()` | `check(name, ok, detail)` lines and a total. |

**Client or bare request?** Default to the client: it is what users run, and it
catches handshake and schema breaks for free. Use `rawMcp` only when the
request itself must be wrong or unusual: missing or mismatched headers, broken
envelopes, `GET`/`HEAD`, no token, the newest protocol revision.

## Steps

1. **Baseline.** Run `node .agents/skills/context-mcp-qa/scripts/smoke.mjs`
   (about ten seconds). A failure here is a finding or a broken build; settle
   which before going on.
2. **Scope.** Start from what you were given: a described scenario, a tool or
   area to probe, or a code change. For a change, read the diff and any
   description that comes with it. With nothing specific, sweep the whole
   surface. List what a client can see of it: tools, arguments, result shape,
   errors, scopes, settings, transport.
3. **Plan scenarios** before writing code, the given ones first: the exact
   behaviour described or claimed, then its edges (empty, huge, missing,
   malformed, wrong type, wrong scope, disabled setting, failing node, pinned
   data, concurrency). Add neighbours that share code with it.
4. **Write one scenario script** next to nothing in the repo: put it in a temp
   folder, import the harness by absolute path, copy the shape of `smoke.mjs`.
   Keep it small and add to it; fix a crash in place instead of rewriting.
5. **Run, read every FAIL.** Decide for each: product bug, or a bug in the
   script. Fix script bugs and rerun. Cross-check surprising results a second
   way (another tool, the REST API, the log).
6. **Report** as below. Delete the scenario script; commit nothing.

## Rules that save a run

- One instance for the whole sweep. Start a second only for a different
  environment variable, and stop it when done.
- New keys use current role and project access. OAuth requires `instance:` scopes such as
  `instance:workflow:list`. The old workflow exposure flag does not grant or deny access.
- Run `node .agents/skills/context-mcp-qa/scripts/lifecycle.mjs` for workflow and data table
  changes, execution results, edit conflicts and key rotation.
- `rest()` throws on a non-2xx answer. Pass `allowFailure: true` when the
  failure is the scenario.
- Provoked errors show up in the log. Pass them to `suspiciousLogLines` as
  `ignore` patterns rather than dropping the log check.
- For a tool that calls out, point the node at a local `node:http` server; do
  not reach the internet.
- A check that cannot fail proves nothing: assert the exact value.

## Report

Lead with the verdict, then what a reader needs to trust or act on it:

- **Verdict**: pass, findings, blocked (could not run), or not applicable.
- **Findings**: for each, the request, what came back, what should have, and
  how severe. Only what you saw on the live server.
- **Covered**: scenarios run, grouped, with the protocol revisions used.
- **Not covered**: what this setup cannot show (queue mode, Postgres, licensed
  features, other users' credentials) and anything you skipped.
