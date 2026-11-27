<script setup lang="ts">
import { N8nButton, N8nCard, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nCard :class="$style.card">
    <template #header>
      <div :class="$style.header">
        <N8nText tag="h3" bold>Daily sales report</N8nText>
      </div>
    </template>

    <div :class="$style.content">
      <N8nText size="small"
        >Send a summary of new orders to the sales team each morning.</N8nText
      >
    </div>
    <template #footer>
      <div :class="$style.footer">
        <N8nText size="small" color="text-light"
          >Runs every day at 09:00</N8nText
        >
        <N8nButton variant="subtle" size="small" label="Edit" />
      </div>
    </template>
  </N8nCard>
</template>

<style module lang="scss">
.card {
  max-width: 400px;
  --card--padding: var(--spacing--sm);
  padding: 0;
}

.content {
  padding: var(--card--padding);
}

.header,
.footer {
  flex: 1;
  padding: var(--card--padding);
  border-color: var(--border-color--subtle);
}

.header {
  border-bottom: var(--border);
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-top: var(--border);
}
</style>
