<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nButton, N8nDropdownMenu } from '@n8n/design-system';

const items = [
  { id: 'alex', label: 'Alex Morgan' },
  { id: 'bob', label: 'Bob Chen' },
  { id: 'casey', label: 'Casey Patel' },
  { id: 'drew', label: 'Drew Wilson' },
  { id: 'sam', label: 'Sam Rivera' },
];

const search = ref('');
const filteredItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  return items.filter((item) => item.label.toLowerCase().includes(query));
});

function select(id: string) {
  const user = items.find((item) => item.id === id);
  if (user) {
    alert(user.label);
  }
}

function onSearch(value: string) {
  search.value = value;
}
</script>

<template>
  <N8nDropdownMenu
    :items="filteredItems"
    searchable
    search-placeholder="Search users..."
    empty-text="No users found"
    @search="onSearch"
    @select="select"
  >
    <template #trigger><N8nButton variant="outline" label="Assign user" /></template>
  </N8nDropdownMenu>
</template>
