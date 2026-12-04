<script setup lang="ts">
import { N8nBadge, N8nCard, N8nDropdownMenu, N8nIconButton, N8nStatusDot, N8nText } from "@n8n/design-system";

const items = [
  { id: "open", label: "Open" },
  { id: "share", label: "Share..." },
  { id: "favorite", label: "Favorite" },
  { id: "duplicate", label: "Duplicate" },
  { id: "move", label: "Move" },
  { id: "unpublish", label: "Unpublish" },
  { id: "archive", label: "Archive", destructive: true, divided: true },
];

const workflows = [
  { id: "1", name: "My workflow 2", updated: "3 weeks ago", created: "17 September", published: true },
  { id: "2", name: "Lead enrichment", updated: "2 months ago", created: "17 September", published: false },
  { id: "3", name: "Weekly report", updated: "2 months ago", created: "14 September", published: false },
];
</script>

<template>
  <div :class="$style.frame">
    <div :class="$style.list">
      <N8nCard v-for="workflow in workflows" :key="workflow.id" :class="$style.card" hoverable>
        <template #header>
          <N8nText tag="h2" bold :class="$style.heading">{{ workflow.name }}</N8nText>
        </template>
        <div :class="$style.description">
          <span>Last updated {{ workflow.updated }}</span>
          <span :class="$style.divider">|</span>
          <span>Created {{ workflow.created }}</span>
        </div>
        <template #append>
          <div :class="$style.actions">
            <N8nBadge v-if="workflow.published" :class="$style.indicator">
              <template #leading><N8nStatusDot variant="success" /></template>
              Published
            </N8nBadge>
            <N8nDropdownMenu :items="items" placement="bottom-end">
              <template #trigger>
                <N8nIconButton
                  variant="ghost"
                  icon="ellipsis"
                  icon-size="medium"
                  :aria-label="`Actions for ${workflow.name}`"
                />
              </template>
            </N8nDropdownMenu>
          </div>
        </template>
      </N8nCard>
    </div>
  </div>
</template>

<style module lang="scss">
/** Cancel the right and bottom padding of the demo container so the list reaches its edges. */
.frame {
  flex: 1;
  align-self: stretch;
  min-width: 0;
  height: 240px;
  margin-right: calc(var(--spacing--xl) * -1);
  margin-bottom: calc(var(--spacing--xl) * -1);
  overflow: hidden;
  mask-image: linear-gradient(to bottom, #000 70%, transparent);
}

.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  padding-right: var(--spacing--xl);
}

.card {
  padding: 0;
  align-items: stretch;
}

.heading {
  display: flex;
  align-items: center;
  padding: var(--spacing--sm) 0 0 var(--spacing--sm);
  font-size: var(--font-size--sm);
  word-break: break-word;
}

.description {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
  min-height: var(--spacing--xl);
  padding: 0 0 var(--spacing--sm) var(--spacing--sm);
  color: var(--color--text--tint-1);
  font-size: var(--font-size--2xs);
}

.divider {
  user-select: none;
}

.actions {
  display: flex;
  align-items: center;
  align-self: stretch;
  justify-content: center;
  gap: var(--spacing--2xs);
  padding: 0 var(--spacing--sm) 0 0;
  cursor: default;
}

.indicator {
  gap: var(--spacing--3xs);
}
</style>
