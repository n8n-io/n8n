<script setup lang="ts">
import { N8nButton, N8nLink, N8nText } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.columns">
    <section :class="$style.column" aria-labelledby="no-results-empty-title">
      <N8nText
        id="no-results-empty-title"
        tag="h4"
        size="small"
        bold
        color="text-dark"
      >
        No items yet
      </N8nText>
      <div :class="$style.state">
        <N8nText tag="p" size="medium" bold color="text-dark">
          No workflows yet
        </N8nText>
        <N8nText tag="p" size="small" color="text-light">
          Create a workflow to automate a task.
        </N8nText>
        <N8nButton label="Create workflow" icon="plus" />
      </div>
    </section>

    <section :class="$style.column" aria-labelledby="no-results-filtered-title">
      <N8nText
        id="no-results-filtered-title"
        tag="h4"
        size="small"
        bold
        color="text-dark"
      >
        No results
      </N8nText>
      <N8nText tag="p" size="small" color="text-light">
        Some workflows may be hidden since filters are applied.
        <N8nLink size="small">Remove filters</N8nLink>
      </N8nText>
      <div :class="$style.state">
        <N8nText tag="p" size="small" color="text-light">
          No workflows found
        </N8nText>
      </div>
    </section>
  </div>
</template>

<style module lang="scss">
.columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--spacing--lg);
  width: 100%;
}

.column {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
}

.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacing--2xs);
  padding: var(--spacing--lg);
  border: var(--border);
  border-radius: var(--radius);
  text-align: center;
}
</style>
