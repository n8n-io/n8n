# AGENTS.md

`workflowDocument` store rules. Global store / event-bus imports inside
`useWorkflowDocument*.ts` composables are blocked by `editor-ui/oxlint.config.mts`
(with `useWorkflowDocumentRenderData.ts` as an explicit legacy exception).

## Core Pattern (CRDT Readiness)

- For state-owning slices that notify consumers, split public intent methods
  (e.g. `setActive(active)`) from private `apply*` mutations (`applyActive(active)`).
  Never return `apply*` from a composable — only the intent method is public.
  (Read-only, cache, and direct-sync composables intentionally omit `apply*` or
  event hooks.)
- Reference implementation: `useWorkflowDocumentActive.ts`.
- Emit changes with VueUse `createEventHook` and return only `.on` (never
  `.trigger` or the raw hook).
- Pass cross-composable dependencies as arguments in new composables rather than
  importing global stores or event buses.

## Reactivity Invariant

Event payloads carrying tracked reactive entities MUST emit the **reactive
proxy** read back from `ref.value` (e.g. `nodes.value[id]`), never the raw input
object passed to the mutation (scalar and snapshot payloads are unaffected).
Listeners store these references; emitting the raw input silently breaks Vue
reactivity.
