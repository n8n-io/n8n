<script setup lang="ts">
import { ref } from "vue";
import { N8nSelect2, N8nText } from "@n8n/design-system";

const sizes = ["mini", "small", "medium", "large", "xlarge"] as const;

const values = ref<Record<string, string | number | undefined>>({
  mini: "production",
  small: "production",
  medium: "production",
  large: "production",
  xlarge: "production",
});

const items = [
  { label: "Production", value: "production" },
  { label: "Staging", value: "staging" },
  { label: "Development", value: "development" },
];
</script>

<template>
  <div :class="$style.list">
    <div v-for="size in sizes" :key="size" :class="$style.row">
      <N8nText size="small" color="text-light" :class="$style.name">{{
        size
      }}</N8nText>
      <N8nSelect2
        v-model="values[size]"
        :items="items"
        :size="size"
        :aria-label="`Environment, ${size}`"
      />
    </div>
  </div>
</template>

<style module lang="scss">
.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
  max-width: 320px;
}

.row {
  display: grid;
  grid-template-columns: 64px 1fr;
  align-items: center;
  gap: var(--spacing--sm);
}

.name {
  font-family: var(--font-family--monospace);
}
</style>
