<script setup lang="ts">
import { ref } from "vue";
import { N8nCheckbox } from "@n8n/design-system";

const rows = ref([
  { id: "1", name: "Lead enrichment", selected: false },
  { id: "2", name: "Weekly report", selected: true },
]);
</script>

<template>
  <table :class="$style.table">
    <tbody>
      <tr v-for="row in rows" :key="row.id">
        <td :class="$style.cell">
          <N8nCheckbox v-model="row.selected" :aria-label="`Select ${row.name}`" />
        </td>
        <td :class="$style.cell">{{ row.name }}</td>
      </tr>
    </tbody>
  </table>
</template>

<style module lang="scss">
.table {
  border-collapse: collapse;
  font-size: var(--font-size--sm);
}

.cell {
  padding: var(--spacing--2xs) var(--spacing--xs);
  border-bottom: var(--border);
  vertical-align: middle;
}
</style>
