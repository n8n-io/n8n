<script setup lang="ts">
import { N8nButton, N8nScrollArea, N8nText } from "@n8n/design-system";

const tables = [
  "Customers",
  "Leads 2024",
  "Support tickets",
  "Invoices",
  "Product catalog",
  "Newsletter subscribers",
  "Order history",
  "Inventory",
];
</script>

<template>
  <div :class="$style.modal">
    <N8nText tag="h3" bold>Pull changes</N8nText>
    <div :class="$style.warning">
      <N8nText size="small">
        These data tables have local changes. A pull will overwrite them.
      </N8nText>
      <N8nScrollArea max-height="96px" type="auto">
        <ul :class="$style.list">
          <li v-for="table in tables" :key="table">{{ table }}</li>
        </ul>
      </N8nScrollArea>
    </div>
    <div :class="$style.footer">
      <N8nButton variant="outline">Cancel</N8nButton>
      <N8nButton>Pull and override</N8nButton>
    </div>
  </div>
</template>

<style module>
.modal {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
  max-width: 420px;
  padding: var(--spacing--md);
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
  box-shadow: var(--shadow--xs);
}
.warning {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  padding: var(--spacing--sm);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
}
.list {
  margin: 0;
  padding-left: var(--spacing--md);
  font-size: var(--font-size--sm);
}
.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--2xs);
}
</style>
