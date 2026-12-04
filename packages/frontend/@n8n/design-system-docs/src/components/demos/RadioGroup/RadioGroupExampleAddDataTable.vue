<script setup lang="ts">
import { ref } from "vue";
import { N8nCard, N8nRadioGroup, N8nRadioGroupItem, N8nText } from "@n8n/design-system";

const selectedOption = ref("scratch");
</script>

<template>
  <N8nCard :class="$style.panel">
    <div :class="$style.content">
      <N8nText bold>Create data table</N8nText>
      <N8nRadioGroup v-model="selectedOption" aria-label="Create data table" :class="$style.radioGroup">
        <N8nRadioGroupItem id="radio-data-table-scratch" value="scratch" label="From scratch" />
        <N8nRadioGroupItem id="radio-data-table-import" value="import" label="Import CSV" />
      </N8nRadioGroup>
      <N8nText v-if="selectedOption === 'import'" size="small" color="text-light">
        Drop a CSV file here or click to upload.
      </N8nText>
    </div>
  </N8nCard>
</template>

<style module lang="scss">
.panel {
  --card--padding: var(--spacing--sm);
  min-width: 280px;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
}

.radioGroup {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
}
</style>
