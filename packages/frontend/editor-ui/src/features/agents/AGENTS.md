# AGENTS.md

Non-lintable gotchas for `editor-ui/src/features/agents/`. New direct `.subtle`,
`.clipboard`, and `RunData.vue` usage is blocked by `editor-ui/oxlint.config.mts`
(three legacy clipboard call sites and tests are explicit exemptions).

- Follow `agents-design-language.md` and reuse `AgentModal.vue` /
  `AgentModalMultiStep.vue` for Agent dialogs; keep Agent-only components out of
  `@n8n/design-system` unless asked.
- Degrade non-critical features (e.g. telemetry) gracefully at the feature
  boundary on plain HTTP origins; never assume `crypto.getRandomValues` implies
  `crypto.subtle` or `crypto.randomUUID()` exists.
- Test non-secure HTTP paths by deleting `crypto.subtle` and
  `crypto.randomUUID` while keeping `crypto.getRandomValues`.
