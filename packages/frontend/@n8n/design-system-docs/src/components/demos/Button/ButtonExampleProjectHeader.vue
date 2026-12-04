<script setup lang="ts">
import { N8nButton, N8nText } from "@n8n/design-system";
</script>

<template>
  <div :class="$style.frame">
    <div :class="$style.app">
      <header :class="$style.header">
        <div :class="$style.title">
          <N8nText tag="h2" step="md" bold color="text-dark">Overview</N8nText>
          <N8nText tag="p" step="sm" color="text-light">
            All the workflows, credentials and data tables you have access to
          </N8nText>
        </div>
        <N8nButton variant="brand" icon="plus" label="Create workflow" />
      </header>
      <div :class="$style.list">
        <div v-for="row in 3" :key="row" :class="$style.row" />
      </div>
    </div>
  </div>
</template>

<style module lang="scss">
/** Cancel the right and bottom padding of the demo container so the app reaches its edges. */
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

.app {
  height: 100%;
  border-top: var(--border);
  border-left: var(--border);
  border-top-left-radius: var(--radius--lg);
  background-color: var(--color--background--light-3);
  overflow: hidden;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--md);
  padding: var(--spacing--md) var(--spacing--lg);
}

.title {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  min-width: 0;
}

.list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  padding: 0 var(--spacing--lg);
}

.row {
  height: 56px;
  border: var(--border);
  border-radius: var(--radius);
  background-color: var(--background--surface);
}
</style>
