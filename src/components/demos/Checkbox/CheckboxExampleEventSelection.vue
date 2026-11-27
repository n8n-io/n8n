<script setup lang="ts">
import { computed, ref } from "vue";
import { N8nCard, N8nCheckbox } from "@n8n/design-system";

const events = ref([
  { name: "n8n.workflow.started", label: "Workflow started", selected: true },
  {
    name: "n8n.workflow.success",
    label: "Workflow succeeded",
    selected: false,
  },
  { name: "n8n.workflow.failed", label: "Workflow failed", selected: true },
]);

const groupSelected = computed(() =>
  events.value.every((event) => event.selected),
);
const groupIndeterminate = computed(
  () => !groupSelected.value && events.value.some((event) => event.selected),
);

/** Select or clear all events in the group. */
function onGroupChecked(value: boolean) {
  for (const event of events.value) event.selected = value;
}
</script>

<template>
  <N8nCard :class="$style.card">
    <div :class="$style.content">
      <N8nCheckbox
        id="checkbox-event-selection-group"
        :model-value="groupSelected"
        :indeterminate="groupIndeterminate"
        @update:model-value="onGroupChecked"
      >
        <template #label><strong>Workflow events</strong></template>
      </N8nCheckbox>
      <ul :class="$style.list">
        <li v-for="event in events" :key="event.name">
          <N8nCheckbox :id="`checkbox-event-selection-${event.name}`" v-model="event.selected" :label="event.label" />
        </li>
      </ul>
    </div>
  </N8nCard>
</template>

<style module lang="scss">
.card {
  --card--padding: var(--spacing--sm);
  min-width: 240px;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
}

.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  margin: 0;
  padding: 0 0 0 var(--spacing--lg);
  list-style: none;
}
</style>
