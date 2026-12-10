# Shapes of a large file

Read this when you name the shape of a large file in "Proposed split:", or
when the user asks you to split a file. A file can have more than one shape.

Each shape has a signal that shows before the file is large. When your change
would add to the signal, put the new part in new files (SKILL.md section 1).
The "Split" line of a shape is for the "Proposed split:" paragraph. Do it only
when the user asks.

## God orchestrator

One view or component that holds many entities: loads, saves, autosave, panels,
push events, telemetry.

- **Signal:** many stores and composables in one script. A sixth store, or a
  second flow with `await`.
- **Examples:** `WorkflowsView.vue` and `NodeView.vue` (20+ stores each),
  `AgentBuilderView.vue`.
- **Split:** one composable for each entity. The view keeps the calls and the
  order between them. An entity that has markup also gets a child component, and
  the child calls its own composable.

```txt
views/
  AgentBuilderView.vue          # composes the entities
  agentBuilder/ExternalUpdateNotice/
    useExternalUpdateNotice.ts  # one entity: state, timers, cleanup
    ExternalUpdateNotice.vue    # its markup and styles
```

## Multi-mode renderer

One component that renders many variants with `v-if` chains.

- **Signal:** a new mode prop, a boolean prop that picks a variant, or a new
  `v-else-if` for a variant. A plain `disabled` or `readonly` prop is not a
  signal.
- **Examples:** `RunData.vue` (63 `v-if` and `v-else-if`), `ParameterInput.vue`
  (43).
- **Split:** one component for each variant. Shared parts become child
  components. The parent picks the variant in one place.

```vue
<!-- Bad: one component, many modes -->
<Composer is-thread :is-editing="false" show-attachments />

<!-- Good: one component for each variant -->
<ThreadComposer :channel-id="channelId" />
```

## Fat form or wizard

One file that holds every field, every step, the validation and the save.

- **Signal:** a ref and a `computed` for each field, or a new step or section
  in the same template.
- **Examples:** `WorkflowSettings.vue`, `AgentSkillModal.vue` (78 `computed`).
- **Split:** the root owns the draft and the save. Each section is a child
  component that gets its part of the draft with `v-model`, and loads its own
  options with its own composable. Conversion rules go to `*.utils.ts`.

```txt
components/WorkflowSettings/
  WorkflowSettings.vue            # dialog, sections, save button
  useWorkflowSettingsForm.ts      # draft, isDirty, save
  workflowSettings.utils.ts       # convertToHMS, redactionPolicyToSave
  components/
    TimeoutSection/
      TimeoutSection.vue          # defineModel() on its part of the draft
    CredentialResolverSection/
      CredentialResolverSection.vue
      useCredentialResolvers.ts   # loads its own options
```

## Props hub

A component with many props that it gives to its children without use.

- **Signal:** a tenth prop, or a prop that the component does not read.
- **Examples:** `AgentChatPanel.vue` (37 props), `InstanceAiInput.vue` (26).
- **Split:** the child gets the data itself, with its own composable or with
  `inject`. Or the parent composes the children through slots, so the hub does
  not stand between them.

## Relocated monster

A composable, store or utils file that took the logic of a large component as
one block.

- **Signal:** a composable with a second source of truth, a store with a second domain, a
  composable or utils file near 300 lines.
- **Examples:** `useCanvasOperations.ts` (4,313 lines),
  `useAgentChatStream.ts`, `builder.store.ts`.
- **Split:** by entity, and move rules to utils. A coordinator composable can
  call the entity composables and hold the steps that go across them. It does not
  hold their code and does not return all their internals.
