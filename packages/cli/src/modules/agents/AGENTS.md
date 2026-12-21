# AGENTS.md

`packages/cli/src/modules/agents` judgment rules. Cross-module boundaries
(`agents-instance-ai-boundary`, `knowledge-module-boundary`) are enforced by
`@n8n/code-health`. Skills are in the `@n8n/backend-module-skills` package.

- **Docs:** update `BUILT_IN_TOOLS.md` when changing built-in tools; see
  `TEST_CHAT_RECOVERY.md` for chat recovery semantics.
- **Responsibility split:** Agents owns data access and authorization; Instance
  AI owns presentation, model policy, and billing. Never persist pruned eval
  configs; authorized draft deletion must still work when Agents is disabled.
- **Skill refs:** never read or write legacy `agents.skills` /
  `agent_history.skills` (only `MigrateAgentSkillsToHub` reads them). Route all
  skill-ref reads/writes through `AgentSkillRefsService`. Compute `configHash`
  on the composed document (`toAgentDocument` / `composeJsonConfig`); skill
  saves do not write Agent rows.
- **Knowledge events:** keep `AgentKnowledgeChangeListener` handlers
  synchronous (not `async`) — `EventService` does not await handlers, so
  synchronous throws surface errors instead of unhandled rejections. Collection
  membership changes (add, remove, delete, move) must invalidate cached
  runtimes; file-only updates do not. Collection agent counts
  (`KnowledgeCollectionUsageProxy`) exclude archived agents.
