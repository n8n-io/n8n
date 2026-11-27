<script setup lang="ts">
import { computed, ref } from "vue";
import { N8nCheckbox } from "@n8n/design-system";

const scopes = ref([
  { id: "workflow:read", label: "Read workflows", selected: true },
  { id: "workflow:create", label: "Create workflows", selected: false },
  { id: "workflow:delete", label: "Delete workflows", selected: false },
]);

const allSelected = computed(() => scopes.value.every((scope) => scope.selected));
const someSelected = computed(() => scopes.value.some((scope) => scope.selected));

/** Select or clear all child scopes. */
function onSelectAll(value: boolean) {
  for (const scope of scopes.value) scope.selected = value;
}
</script>

<template>
  <div role="group" aria-labelledby="checkbox-scopes-label" :class="$style.group">
    <span id="checkbox-scopes-label" :class="$style.title">Workflow scopes</span>
    <N8nCheckbox
      id="checkbox-select-all"
      :model-value="allSelected"
      :indeterminate="someSelected && !allSelected"
      label="Select all"
      @update:model-value="onSelectAll"
    />
    <div :class="$style.children">
      <N8nCheckbox v-for="scope in scopes" :id="`checkbox-select-all-${scope.id}`" :key="scope.id" v-model="scope.selected" :label="scope.label" />
    </div>
  </div>
</template>

<style module lang="scss">
.group {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
}

.title {
  font-size: var(--font-size--sm);
  font-weight: var(--font-weight--bold);
}

.children {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  padding-left: var(--spacing--lg);
}
</style>
