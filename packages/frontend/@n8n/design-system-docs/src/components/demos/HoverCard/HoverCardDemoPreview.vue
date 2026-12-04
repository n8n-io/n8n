<script setup lang="ts">
import { N8nHoverCard, N8nIcon, N8nText } from "@n8n/design-system";

const attributes = [
  { label: "Status", value: "Active" },
  { label: "Trigger", value: "Webhook" },
  { label: "Nodes", value: "12" },
  { label: "Executions", value: "1,284" },
];
</script>

<template>
  <N8nHoverCard side="bottom" align="start" max-width="18rem">
    <template #trigger>
      <a href="#" class="trigger">
        <N8nIcon icon="workflow" size="small" />
        Sync CRM contacts
      </a>
    </template>
    <template #content>
      <div class="header">
        <N8nText step="sm" bold>Sync CRM contacts</N8nText>
        <N8nText step="xs" color="text-base">
          Copies new HubSpot contacts to a Google Sheet every hour.
        </N8nText>
      </div>
      <dl class="attributes">
        <template v-for="attribute in attributes" :key="attribute.label">
          <dt>{{ attribute.label }}</dt>
          <dd>{{ attribute.value }}</dd>
        </template>
      </dl>
      <N8nText tag="p" step="xs" color="text-light" class="meta">
        Updated 2 hours ago by Jane Doe
      </N8nText>
    </template>
  </N8nHoverCard>
</template>

<style scoped>
.trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing--3xs);
  color: var(--text-color);
  text-decoration: underline;
}

.header {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  padding: var(--spacing--xs);
  border-bottom: var(--border);
}

.attributes {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--spacing--4xs) var(--spacing--sm);
  margin: 0;
  padding: var(--spacing--xs);
  font-size: var(--font-size--2xs);

  dt {
    color: var(--text-color--subtle);
  }

  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
}

.meta {
  margin: 0;
  padding: var(--spacing--xs);
  border-top: var(--border);
}
</style>
