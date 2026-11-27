<script setup lang="ts">
import { N8nScrollArea, N8nText } from "@n8n/design-system";

const metrics = [
  { name: "Correctness", value: "0.86", delta: "+0.04" },
  { name: "Helpfulness", value: "0.91", delta: "+0.02" },
  { name: "Tool usage", value: "0.78", delta: "-0.03" },
  { name: "Latency (s)", value: "2.4", delta: "-0.3" },
  { name: "Tokens", value: "1,820", delta: "+120" },
  { name: "Categorization", value: "0.94", delta: "0.00" },
  { name: "String similarity", value: "0.72", delta: "+0.05" },
];
</script>

<template>
  <N8nScrollArea
    type="always"
    enable-horizontal-scroll
    :enable-vertical-scroll="false"
    :class="$style.scroll"
  >
    <div :class="$style.row">
      <div v-for="metric in metrics" :key="metric.name" :class="$style.card">
        <N8nText size="small" color="text-light">{{ metric.name }}</N8nText>
        <N8nText size="xlarge" bold>{{ metric.value }}</N8nText>
        <N8nText size="xsmall" color="text-light">{{ metric.delta }} from last run</N8nText>
      </div>
    </div>
  </N8nScrollArea>
</template>

<style module>
.scroll {
  width: 100%;
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
  background-color: var(--background--surface);
}
.row {
  display: flex;
  gap: var(--spacing--xs);
  padding: var(--spacing--sm);
}
.card {
  display: flex;
  flex-direction: column;
  flex: 0 0 160px;
  gap: var(--spacing--4xs);
  padding: var(--spacing--sm);
  border: 1px solid var(--border-color);
  border-radius: var(--radius--sm);
}
</style>
