<script setup lang="ts">
import { N8nButton, N8nIconButton, N8nStatusDot, N8nText } from '@n8n/design-system';
import { ref } from 'vue';

const isVisible = ref(true);

/** Hides the notice. */
function dismiss() {
  isVisible.value = false;
}

/** Shows the notice again. */
function reset() {
  isVisible.value = true;
}
</script>

<template>
  <div v-if="isVisible" class="pill">
    <N8nStatusDot variant="success" />
    <N8nText size="small">AI Assistant is free to try on this instance</N8nText>
    <N8nIconButton
      icon="x"
      variant="ghost"
      size="xsmall"
      aria-label="Dismiss"
      class="dismiss"
      @click="dismiss"
    />
  </div>
  <N8nButton v-else variant="outline" size="small" label="Show notice again" @click="reset" />
</template>

<style scoped>
.pill {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing--2xs);
  padding: var(--spacing--4xs) var(--spacing--4xs) var(--spacing--4xs) var(--spacing--xs);
  border: var(--border);
  border-radius: var(--radius--full);
  background-color: var(--color--background--light-3);
}

.dismiss {
  --button--radius: var(--radius--full);
}
</style>
