<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';
import type { SelectOptionBase } from '@n8n/design-system';

type BuilderMode = 'build' | 'plan';

interface ModeItem extends SelectOptionBase<BuilderMode> {
  description: string;
}

const mode = ref<BuilderMode>('build');

const items: ModeItem[] = [
  { value: 'build', label: 'Build', description: 'Build right away · 1 credit', icon: 'box' },
  { value: 'plan', label: 'Plan', description: 'Refine requirements first · free', icon: 'scroll-text' },
];

const currentMode = computed(function findCurrentMode() {
  return items.find((item) => item.value === mode.value) ?? items[0];
});

/** Read the description from an option in the item-label slot. */
function getDescription(item: SelectOptionBase) {
  return (item as ModeItem).description;
}
</script>

<template>
  <div :class="$style.composer">
    <N8nText size="small" color="text-light">Ask n8n AI to build a workflow...</N8nText>
    <div :class="$style.toolbar">
      <N8nSelect2
        v-model="mode"
        :items="items"
        :icon="currentMode.icon"
        variant="ghost"
        size="medium"
        aria-label="Builder mode"
      >
        <template #default>{{ currentMode.label }}</template>
        <template #item-label="{ item }">
          <span :class="$style.itemStack">
            <N8nText tag="span" size="medium">{{ item.label }}</N8nText>
            <N8nText tag="span" size="small" color="text-base">{{ getDescription(item) }}</N8nText>
          </span>
        </template>
      </N8nSelect2>
    </div>
  </div>
</template>

<style module lang="scss">
.composer {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--lg);
  width: 100%;
  max-width: 420px;
  padding: var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--color--background--light-3);
}

.toolbar {
  display: flex;
  align-items: center;
}

.itemStack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--5xs);
}
</style>
