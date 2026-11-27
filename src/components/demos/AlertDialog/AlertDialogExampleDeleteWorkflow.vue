<script setup lang="ts">
import { ref } from "vue";
import { N8nAlertDialog, N8nDropdownMenu, N8nIconButton, N8nText } from "@n8n/design-system";

const items = [
  { id: "open", label: "Open", icon: { type: "icon", value: "external-link" } },
  { id: "duplicate", label: "Duplicate", icon: { type: "icon", value: "copy" } },
  { id: "move", label: "Move", icon: { type: "icon", value: "folder" } },
  {
    id: "delete",
    label: "Delete",
    icon: { type: "icon", value: "trash-2" },
    destructive: true,
    divided: true,
  },
] as const;

const menuOpen = ref(true);
const dialogOpen = ref(false);
const loading = ref(false);
const deleted = ref(false);

/** Simulates a request to the server. */
function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens the alert dialog when the user selects the destructive action. */
function onSelect(id: string) {
  if (id === "delete") {
    dialogOpen.value = true;
  }
}

async function deleteWorkflow() {
  loading.value = true;
  await wait(1200);
  loading.value = false;
  deleted.value = true;
  dialogOpen.value = false;
}
</script>

<template>
  <div :class="$style.row">
    <div :class="$style.info">
      <N8nText bold>Lead enrichment</N8nText>
      <N8nText size="small" color="text-light">
        {{ deleted ? "Deleted" : "Last updated 2 months ago" }}
      </N8nText>
    </div>
    <N8nDropdownMenu v-model="menuOpen" :items="[...items]" placement="bottom-end" @select="onSelect">
      <template #trigger>
        <N8nIconButton
          variant="ghost"
          icon="ellipsis"
          icon-size="medium"
          aria-label="Actions for Lead enrichment"
          :disabled="deleted"
        />
      </template>
    </N8nDropdownMenu>
  </div>
  <N8nAlertDialog
    v-model:open="dialogOpen"
    title='Delete "Lead enrichment" workflow?'
    description="n8n deletes the workflow and its executions. This can't be undone."
    action-label="Delete"
    action-variant="destructive"
    :loading="loading"
    @action="deleteWorkflow"
  />
</template>

<style module lang="scss">
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--md);
  width: 100%;
  max-width: 480px;
  min-height: 200px;
  align-self: flex-start;
}

.info {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
}
</style>
