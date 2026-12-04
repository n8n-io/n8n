<script setup lang="ts">
import { computed, ref } from "vue";
import { N8nButton, N8nDropdownMenu } from "@n8n/design-system";

const sortOptions = [
  { id: "updated", label: "Last updated" },
  { id: "created", label: "Date created" },
  { id: "name-asc", label: "Name: A to Z" },
  { id: "name-desc", label: "Name: Z to A" },
  { id: "last-executed", label: "Last executed" },
];
const sortBy = ref("updated");
const items = computed(() => [
  { id: "sort", label: "Sort by", header: true },
  ...sortOptions.map((option) => ({
    ...option,
    checked: sortBy.value === option.id,
    keepOpen: true,
  })),
  {
    id: "reset",
    label: "Reset",
    icon: { type: "icon" as const, value: "undo-2" },
    divided: true,
    keepOpen: true,
  },
]);

const triggerLabel = computed(
  () =>
    sortOptions.find((option) => option.id === sortBy.value)?.label ??
    "Sort by",
);

function select(id: string) {
  if (id === "reset") {
    sortBy.value = "updated";
  } else if (sortOptions.some((option) => option.id === id)) {
    sortBy.value = id;
  }
}
</script>

<template>
  <N8nDropdownMenu :items="items" @select="select" placement="bottom-end">
    <template #trigger
      ><N8nButton variant="outline" :label="triggerLabel"
    /></template>
  </N8nDropdownMenu>
</template>
