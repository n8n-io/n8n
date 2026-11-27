<script setup lang="ts">
import { ref } from 'vue';
import { N8nIcon, N8nInput } from '@n8n/design-system';

const search = ref('');
</script>

<template>
  <N8nInput
    v-model="search"
    :class="$style.search"
    size="medium"
    placeholder="Search workflows"
    aria-label="Search workflows"
    clearable
  >
    <template #prefix>
      <N8nIcon icon="search" />
    </template>
  </N8nInput>
</template>

<style module lang="scss">
.search {
  width: 280px;
}
</style>
