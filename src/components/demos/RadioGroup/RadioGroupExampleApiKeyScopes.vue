<script setup lang="ts">
import { ref } from "vue";
import { N8nRadioGroup, N8nRadioGroupItem } from "@n8n/design-system";

const mode = ref("all");

const modeOptions = [
  {
    value: "all",
    label: "All",
    description: "Full access to everything this instance offers.",
  },
  {
    value: "readOnly",
    label: "Read only",
    description: "View workflows and data without making changes.",
  },
  {
    value: "custom",
    label: "Custom",
    description: "Choose exactly which scopes to grant.",
  },
];
</script>

<template>
  <N8nRadioGroup
    v-model="mode"
    orientation="vertical"
    aria-label="Scopes"
    :class="$style.modes"
  >
    <div
      v-for="option in modeOptions"
      :key="option.value"
      :class="[$style.modeCard, mode === option.value && $style.modeCardActive]"
      @click="mode = option.value"
    >
      <N8nRadioGroupItem
        :id="`radio-scopes-${option.value}`"
        :value="option.value"
        :label="option.label"
        :description="option.description"
      />
    </div>
  </N8nRadioGroup>
</template>

<style module lang="scss">
.modes {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--spacing--2xs);
  max-width: 360px;
}

.modeCard {
  padding: var(--spacing--xs) var(--spacing--xs);
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--background--surface);
  cursor: pointer;
}

.modeCardActive {
  background: var(--color--background--light-2);
  border-color: var(--color--primary);
}
</style>
