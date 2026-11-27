<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2 } from '@n8n/design-system';
import type { SelectItem } from '@n8n/design-system';

const destination = ref('');

const items: SelectItem[] = [
  { label: 'Instance', value: 'instance', icon: 'globe' },
  { type: 'separator' },
  {
    type: 'group',
    label: 'Projects',
    items: [
      { label: 'Marketing', value: 'project-marketing', icon: 'layers' },
      { label: 'Sales ops', value: 'project-sales', icon: 'layers' },
      { label: 'Finance', value: 'project-finance', icon: 'layers', disabled: true },
    ],
  },
  {
    type: 'group',
    label: 'Personal',
    items: [{ label: 'My workflows', value: 'personal', icon: 'user' }],
  },
];
</script>

<template>
  <N8nSelect2
    v-model="destination"
    :items="items"
    placeholder="Select a destination"
    aria-label="Destination"
    size="medium"
    :class="$style.select"
  />
</template>

<style module lang="scss">
.select {
  width: 260px;
}
</style>
