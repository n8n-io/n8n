# AGENTS.md

`workflowDocument` store rules. Global store / event-bus imports inside
composables are blocked by `editor-ui/oxlint.config.mts`.

## Core Pattern (CRDT Readiness)

- Split every domain slice into a public intent method (e.g. `setActive(active)`)
  and a private `apply*` mutation (`applyActive(active)`). Never return `apply*`
  from a composable — only the intent method is public.
- Reference implementation: `useWorkflowDocumentActive.ts`.
- Emit changes with VueUse `createEventHook` and return only `.on` (never
  `.trigger` or the raw hook).
- Pass cross-composable dependencies as arguments (never import global stores or
  event buses).

## Reactivity Invariant

Event payloads MUST carry the **reactive proxy** read back from `ref.value`
(e.g. `nodes.value[id]`), never the raw input object passed to the mutation.
Listeners store these references; emitting the raw input silently breaks Vue
reactivity.
