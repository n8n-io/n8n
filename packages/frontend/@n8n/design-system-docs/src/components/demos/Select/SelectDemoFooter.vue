<script setup lang="ts">
import { ref } from "vue";
import { N8nIcon, N8nSelect2, N8nText } from "@n8n/design-system";

const project = ref<string | number | undefined>("marketing");
const open = ref(false);
const createCount = ref(0);

const items = [
  { label: "Marketing", value: "marketing" },
  { label: "Sales operations", value: "sales-operations" },
  { label: "Customer support", value: "customer-support" },
];

/** Close the list and start the create flow. */
function onCreateProject() {
  open.value = false;
  createCount.value += 1;
}
</script>

<template>
  <div :class="$style.field">
    <N8nSelect2
      v-model="project"
      v-model:open="open"
      :items="items"
      size="medium"
      aria-label="Project"
    >
      <template #footer>
        <button
          type="button"
          :class="$style.action"
          @click.stop="onCreateProject"
        >
          <N8nIcon icon="plus" size="small" />
          <N8nText tag="span" size="small">Create new project</N8nText>
        </button>
      </template>
    </N8nSelect2>
    <N8nText size="small" color="text-light"
      >Create clicked {{ createCount }} times</N8nText
    >
  </div>
</template>

<style module lang="scss">
.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  width: 260px;
}

.action {
  display: flex;
  align-items: center;
  gap: var(--spacing--3xs);
  width: 100%;
  min-height: var(--height--xl);
  padding: 0 var(--spacing--xs);
  border: none;
  background: transparent;
  color: var(--color--primary);
  cursor: pointer;

  &:hover {
    background-color: var(--color--background--light-1);
  }
}
</style>
