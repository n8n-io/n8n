<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2, N8nSettingsRow } from '@n8n/design-system';

const requireApproval = ref('whenConfigured');

const items = [
  { label: 'Set per project or workflow', value: 'whenConfigured' },
  { label: 'Always required', value: 'always' },
];
</script>

<template>
  <div :class="$style.frame">
    <N8nSettingsRow
      title="Require approval"
      description="Workflow changes must be reviewed and approved before they are published."
    >
      <template #action>
        <N8nSelect2 v-model="requireApproval" :items="items" size="medium" aria-label="Require approval" />
      </template>
    </N8nSettingsRow>
  </div>
</template>

<style module lang="scss">
.frame {
  width: 100%;
  max-width: 640px;
}
</style>
