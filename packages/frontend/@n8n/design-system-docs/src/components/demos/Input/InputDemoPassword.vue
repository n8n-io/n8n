<script setup lang="ts">
import { ref } from 'vue';
import { N8nInput, N8nInputLabel } from '@n8n/design-system';

const password = ref('');
</script>

<template>
  <N8nInputLabel :class="$style.field" input-name="password-demo" label="Password">
    <N8nInput
      id="password-demo"
      v-model="password"
      type="password"
      name="password"
      autocomplete="current-password"
    />
  </N8nInputLabel>
</template>

<style module lang="scss">
.field {
  width: 280px;
}
</style>
