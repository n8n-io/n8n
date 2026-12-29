# AGENTS.md

`packages/@n8n/agents` judgment rules.

- **Style:** do not prefix private properties with `_`. Keep the fluent builder
  pattern with lazy `ensureBuilt()` and Zod schemas only.
- **Engine injection (`EngineAgent`):** keep `Agent.build()` `protected` so
  runtime engines override construction without exposing `.build()` to callers.
- **Integration cassettes:** follow the 3-step live → record → replay workflow
  with `TZ=UTC` and deterministic request bodies (no random IDs or current
  timestamps in HTTP payloads).
- **PR titles:** include `(no-changelog)` while Agents is not GA.
