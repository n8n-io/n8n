<script setup lang="ts">
import { ref } from 'vue';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nSettingsRow,
  N8nSettingsRowGroup,
  N8nText,
} from '@n8n/design-system';

const open = ref(false);

const rows = [
  { title: 'n8n version', value: '1.92.0' },
  { title: 'Source code', value: 'github.com/n8n-io/n8n' },
  { title: 'License', value: 'Sustainable Use License' },
];
</script>

<template>
  <N8nButton variant="outline" label="About n8n" @click="open = true" />
  <N8nDialog
    v-model:open="open"
    header="About n8n"
    aria-description="Version and license information for this n8n instance."
    size="large"
  >
    <N8nDialogBody>
      <N8nSettingsRowGroup>
        <N8nSettingsRow v-for="row in rows" :key="row.title" :title="row.title">
          <template #action>
            <N8nText size="medium" color="text-dark">{{ row.value }}</N8nText>
          </template>
        </N8nSettingsRow>
      </N8nSettingsRowGroup>
    </N8nDialogBody>
  </N8nDialog>
</template>
