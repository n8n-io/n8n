<script setup lang="ts">
import { ref } from "vue";
import { N8nHoverCard, N8nIcon, N8nText } from "@n8n/design-system";

const isOpen = ref(false);

const rows = [
  { label: "Input", value: "1,024" },
  { label: "Cache read", value: "512" },
  { label: "Output", value: "238" },
  { label: "Total", value: "1,774" },
];

function toggle() {
  isOpen.value = !isOpen.value;
}
</script>

<template>
  <N8nHoverCard
    v-model:open="isOpen"
    :open-delay="200"
    :close-delay="100"
    side="bottom"
    align="end"
    :side-offset="6"
    max-width="22rem"
  >
    <template #trigger>
      <button
        type="button"
        :class="$style.trigger"
        aria-label="1,774 tokens in this turn"
        @click.stop="toggle"
      >
        <N8nIcon icon="hash" :size="12" />
        <span>1.8K</span>
      </button>
    </template>
    <template #content>
      <div :class="$style.content">
        <N8nText step="sm" bold>Turn token usage</N8nText>
        <dl :class="$style.rows">
          <template v-for="row in rows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </template>
        </dl>
      </div>
    </template>
  </N8nHoverCard>
</template>

<style module>
.trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing--5xs);
  padding: var(--spacing--5xs) var(--spacing--3xs);
  border: var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-color--subtle);
  font-size: var(--font-size--2xs);
  font-weight: var(--font-weight--bold);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  cursor: pointer;
}

.trigger:hover,
.trigger:focus-visible {
  color: var(--text-color);
  background-color: var(--background--hover);
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  padding: var(--spacing--sm);
}

.rows {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--spacing--4xs) var(--spacing--lg);
  margin: 0;
  font-size: var(--font-size--2xs);
}

.rows dt {
  color: var(--text-color--subtle);
}

.rows dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
</style>
