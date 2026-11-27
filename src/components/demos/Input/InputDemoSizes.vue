<script setup lang="ts">
import { N8nInput } from '@n8n/design-system';

const sizes = ['mini', 'small', 'medium', 'large', 'xlarge'] as const;
</script>

<template>
  <div :class="$style.stack">
    <N8nInput
      v-for="size in sizes"
      :key="size"
      :size="size"
      :placeholder="`Size ${size}`"
      :aria-label="`Input size ${size}`"
    />
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 280px;
}
</style>
