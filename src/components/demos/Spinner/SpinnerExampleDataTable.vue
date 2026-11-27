<script setup lang="ts">
import { N8nSpinner, N8nText } from "@n8n/design-system";

const rows = [
  { id: 1, name: "Acme Corp", status: "Active" },
  { id: 2, name: "Globex", status: "Trial" },
  { id: 3, name: "Initech", status: "Churned" },
];
</script>

<template>
  <div :class="$style.frame">
    <div :class="$style.indicator">
      <N8nSpinner size="small" />
      <N8nText size="small">Loading...</N8nText>
    </div>
    <table :class="$style.table">
      <thead>
        <tr>
          <th>id</th>
          <th>name</th>
          <th>status</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>{{ row.id }}</td>
          <td>{{ row.name }}</td>
          <td>{{ row.status }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style module lang="scss">
.frame {
  position: relative;
  width: 100%;
  padding-top: var(--spacing--xl);
  border: var(--border);
  border-radius: var(--radius);
}

.indicator {
  position: absolute;
  top: var(--spacing--xs);
  right: var(--spacing--xs);
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
  padding: var(--spacing--2xs) var(--spacing--xs);
  background: var(--color--background--light-3);
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size--2xs);

  th,
  td {
    padding: var(--spacing--2xs) var(--spacing--xs);
    border-top: var(--border);
    text-align: left;
  }
}
</style>
