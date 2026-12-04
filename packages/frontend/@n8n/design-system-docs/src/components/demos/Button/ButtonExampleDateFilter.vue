<script setup lang="ts">
import { N8nButton, N8nCard, N8nIconButton, N8nText } from "@n8n/design-system";
</script>

<template>
  <div class="example">
    <N8nIconButton icon="funnel" variant="outline" aria-label="Filter" />
    <N8nCard class="popover">
      <template #header>
        <N8nText tag="p" step="sm" bold color="text-dark">Date range</N8nText>
      </template>
      <div class="range">
        <N8nText step="sm" color="text-base">1 May 2025</N8nText>
        <N8nText step="sm" color="text-light">–</N8nText>
        <N8nText step="sm" color="text-base">31 May 2025</N8nText>
      </div>
      <template #footer>
        <div class="footer">
          <N8nButton variant="ghost" size="small" label="Clear" />
          <N8nButton variant="solid" size="small" label="Apply" />
        </div>
      </template>
    </N8nCard>
  </div>
</template>

<style scoped>
.example {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--spacing--4xs);
  width: 280px;
  margin: 0 auto;
}

.popover {
  --card--padding: var(--spacing--sm);
  width: 100%;
  box-shadow: var(--shadow--md, var(--shadow--xs));
}

.range {
  display: flex;
  gap: var(--spacing--2xs);
  padding: var(--spacing--2xs) var(--spacing--xs);
  border: var(--border);
  border-radius: var(--radius);
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--2xs);
  width: 100%;
  padding-top: var(--spacing--sm);
}
</style>
