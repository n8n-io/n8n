<script setup lang="ts">
import { ref } from 'vue';
import { N8nSettingsRow, N8nSettingsRowGroup, N8nSwitch2 } from '@n8n/design-system';

const redactProduction = ref(false);
</script>

<template>
  <N8nSettingsRowGroup :class="$style.group">
    <N8nSettingsRow
      title="Redact production execution data"
      :description="
        redactProduction
          ? 'Input and output data of production executions is hidden.'
          : 'Input and output data of production executions is visible.'
      "
    >
      <template #action>
        <N8nSwitch2
          v-model="redactProduction"
          size="large"
          aria-label="Redact production execution data"
        />
      </template>
    </N8nSettingsRow>
  </N8nSettingsRowGroup>
</template>

<style module lang="scss">
.group {
  width: 100%;
}
</style>
