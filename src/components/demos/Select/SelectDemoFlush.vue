<script setup lang="ts">
import { ref } from "vue";
import { N8nSelect2, N8nText } from "@n8n/design-system";

const sortBy = ref<string | number | undefined>("updated");

const items = [
  { label: "Last updated", value: "updated" },
  { label: "Last created", value: "created" },
  { label: "Name (A-Z)", value: "name-asc" },
  { label: "Name (Z-A)", value: "name-desc" },
];
</script>

<template>
  <div :class="$style.toolbar">
    <N8nText size="small" color="text-light">12 workflows</N8nText>
    <div :class="$style.sort">
      <N8nText size="small" color="text-light">Sort by</N8nText>
      <N8nSelect2
        v-model="sortBy"
        :items="items"
        variant="flush"
        size="small"
        aria-label="Sort workflows"
      />
    </div>
  </div>
</template>

<style module lang="scss">
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--sm);
  width: 100%;
  max-width: 420px;
  padding: var(--spacing--2xs) var(--spacing--sm);
  border-bottom: var(--border);
}

.sort {
  display: flex;
  align-items: center;
  gap: var(--spacing--3xs);
}
</style>
