<script setup lang="ts">
import { ref } from "vue";
import { N8nCard, N8nCheckbox, N8nText } from "@n8n/design-system";

const filters = ref({ showArchived: false });

/** Update one filter value. */
function setKeyValue(key: "showArchived", value: boolean) {
  filters.value[key] = value;
}
</script>

<template>
  <N8nCard :class="$style.panel">
    <div :class="$style.content">
      <N8nText size="small" bold>Filters</N8nText>
      <N8nCheckbox
        id="checkbox-show-archived"
        label="Show archived workflows"
        :model-value="filters.showArchived"
        @update:model-value="setKeyValue('showArchived', $event)"
      />
    </div>
  </N8nCard>
</template>

<style module lang="scss">
.panel {
  --card--padding: var(--spacing--sm);
  min-width: 240px;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
}
</style>
