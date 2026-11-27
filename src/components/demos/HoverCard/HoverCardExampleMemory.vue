<script setup lang="ts">
import { N8nHoverCard, N8nIcon, N8nText } from "@n8n/design-system";

const memories = [
  {
    id: "1",
    sentences: [
      "The user works on the marketing team.",
      "The user prefers short answers with bullet points.",
    ],
  },
  {
    id: "2",
    sentences: ["The user reports weekly to the head of growth."],
  },
];
</script>

<template>
  <N8nHoverCard
    :open-delay="400"
    :close-delay="0"
    side="bottom"
    align="end"
    :side-offset="8"
    max-width="24rem"
    max-height="280px"
    enable-scrolling
  >
    <template #trigger>
      <div :class="$style.trigger" tabindex="0">
        <N8nIcon icon="brain" size="small" />
        <span>{{ memories.length }} memories used</span>
      </div>
    </template>
    <template #content>
      <div v-for="memory in memories" :key="memory.id" :class="$style.section">
        <N8nText step="sm" bold>Key memory</N8nText>
        <ul :class="$style.list">
          <li v-for="sentence in memory.sentences" :key="sentence">
            <N8nText step="sm" tag="p" :class="$style.sentence">{{ sentence }}</N8nText>
          </li>
        </ul>
      </div>
    </template>
  </N8nHoverCard>
</template>

<style module>
.trigger {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
  padding: 0 var(--spacing--xs);
  font-size: var(--font-size--2xs);
  font-weight: var(--font-weight--medium);
  color: var(--text-color--subtler);
  user-select: none;
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  padding: var(--spacing--sm);
  border-bottom: var(--border);
}

.list {
  margin: 0;
  padding-left: var(--spacing--sm);
}

.list li {
  margin-bottom: var(--spacing--2xs);
  list-style-type: disc;
}

.list li::marker {
  color: var(--border-color);
}

.sentence {
  margin: 0;
  line-height: var(--line-height--xl);
  color: var(--text-color--subtle);
}
</style>
