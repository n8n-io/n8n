<script setup lang="ts">
import { ref } from 'vue';
import { N8nSettingsRow, N8nSettingsRowGroup, N8nSwitch2, N8nText } from '@n8n/design-system';

const saveManual = ref(true);
const saveProduction = ref(false);
</script>

<template>
  <section :class="$style.section" aria-labelledby="forms-settings-heading">
    <N8nText id="forms-settings-heading" tag="h3" bold>Execution data</N8nText>
    <N8nSettingsRowGroup>
      <N8nSettingsRow
        title="Save manual executions"
        description="Keep data from executions that you start in the editor."
      >
        <template #action>
          <N8nSwitch2 v-model="saveManual" size="large" aria-label="Save manual executions" />
        </template>
      </N8nSettingsRow>
      <N8nSettingsRow
        title="Save production executions"
        description="Keep data from executions that triggers start."
      >
        <template #action>
          <N8nSwitch2
            v-model="saveProduction"
            size="large"
            aria-label="Save production executions"
          />
        </template>
      </N8nSettingsRow>
    </N8nSettingsRowGroup>
  </section>
</template>

<style module lang="scss">
.section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
}
</style>
