<script setup lang="ts">
import { N8nBadge, N8nCard, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nCard :class="$style.card" hoverable>
    <div :class="$style.title">
      <N8nText bold>Slack account</N8nText>
      <N8nBadge size="xxsmall">Read only</N8nBadge>
      <N8nBadge size="xxsmall" variant="warning">Needs setup</N8nBadge>
    </div>
    <N8nText size="small" color="text-light"
      >Slack API · Last updated 2 days ago</N8nText
    >
  </N8nCard>
</template>

<style module lang="scss">
.card {
  width: 100%;
  max-width: 420px;
}

.title {
  display: flex;
  align-items: center;
  margin-bottom: var(--spacing--3xs);
  gap: var(--spacing--3xs);
}
</style>
