<script setup lang="ts">
import { ref } from 'vue';
import { N8nToggleGroup, N8nToggle } from '@n8n/design-system';

const alignment = ref('left');
</script>

<template>
  <N8nToggleGroup v-model="alignment" type="single" variant="outline" aria-label="Text alignment">
    <template #default="{ variant, size, disabled }">
      <N8nToggle value="left" label="Align left" icon="align-right" :variant="variant" :size="size" :disabled="disabled" />
      <N8nToggle value="center" label="Align center" icon="stream" :variant="variant" :size="size" :disabled="disabled" />
      <N8nToggle value="right" label="Align right" icon="align-right" :variant="variant" :size="size" :disabled="disabled" />
    </template>
  </N8nToggleGroup>
</template>
