# AGENTS.md

`packages/cli/src/modules/knowledge` judgment rules. Cross-module isolation
(`knowledge-module-boundary`) and TypeORM boundaries are enforced by
`@n8n/code-health`; tool contracts are pinned by snapshot tests.

- **Contracts & env vars:** changing root contracts (`KnowledgeConsumerScope`,
  `KnowledgeRetriever`, `KnowledgeSandboxProvider`, `KnowledgeCollectionUsage`,
  `KnowledgeEventMap`) needs team agreement. Keep `projectId` in sandbox ID
  derivation for byte-identity. Never rename `N8N_KNOWLEDGE_*` env vars.
- **Retrieval & sandboxes:** never silently cap retrieval budgets, and do not
  pre-warm sandboxes on collection writes. `moduleSettings.knowledge.sandboxConfigured`
  reads `SandboxSettingsService.isAgentSandboxConfigured()` directly rather than
  `KnowledgeAvailabilityService` (registry calls `settings()` before activation).
- **Deletion & moves:** DB cascades do not delete stored binary bytes. Delete
  `binary_data` rows in-transaction and delete external storage (disk/S3/Azure)
  post-commit. Collection moves and uploads lock the collection row on
  PostgreSQL and re-verify project ownership inside the deletion fence.
- **Private collections:** a private collection (`kind = 'agent'`) is in the
  personal project of the service account of its agent. It is hidden: a query
  for shared collections filters on `kind = 'shared'`, never on `projectId`,
  so the project routes answer 404 and an agent cannot link it. With
  collections on, new own files of an agent go in its private collection, and
  the reads also include its files in `agent_files` until a migration moves
  them. With collections off, only the place of a new file changes: it goes in
  `agent_files`. List, read, delete, retrieval and the storage total always use
  both places, so the switch hides no own file. Get them through
  `KnowledgeOwnFilesService.ownFiles` and do not read the collections flag for
  this. Retrieval and the mirror read
  them through `KnowledgeOwnFileReaderService`, which uses only repositories:
  the own files service refreshes the mirror, so the mirror cannot inject it.
  The mirror puts them at its root, not under a slug. The first upload creates
  the private collection. An agent delete, also from a project delete, deletes the
  content of both places without a flag read (`KnowledgeOwnFilesService.deleteAll`,
  or `KnowledgeFileCleanupService.deleteStoredBytes` when the module is off). It
  runs in the agent cleanup, before the agent row goes: the cascade removes the
  file rows before the user deletion handler of the service account runs.
- **Custom MCP server files:** `KnowledgeMcpServerFileService` serves the files
  of custom MCP servers (table `knowledge_mcp_server_file`) without a sandbox.
  The mcp-servers module checks the server and the user. A server delete is
  soft, so no cascade runs: it calls `deleteAll`, which deletes the rows first
  and the content after. Project and user deletes include these files.
- **Disabled module:** when `N8N_DISABLED_MODULES=knowledge`, TypeORM omits
  knowledge entity metadata — guard any cross-module `KnowledgeFileRepository`
  access through `KnowledgeAvailabilityService`.
- **Agents switch:** Collections are a Preview feature behind the "Enable
  Agents" switch. `KnowledgeCollectionUsage.isAgentsEnabled()` reads the
  database, because workers do not refresh the cached module settings. This
  dependency is temporary. When knowledge has a consumer other than Agents,
  remove the Agents check from `isCollectionsEnabled()`, `isAgentsEnabled` from
  the contract, and the Agents part of `useCollectionsAvailability()`.
- **Conventions:** import entities via `entities/index.ts`, log with
  `logger.scoped('knowledge')`, read `KNOWLEDGE_COLLECTIONS_FLAG` only through
  `KnowledgeAvailabilityService` / `useIsCollectionsEnabled`, and never mix
  `git mv` with behavior changes in one PR.
