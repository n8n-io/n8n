<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { N8nIcon, N8nInput, N8nText } from "@n8n/design-system";

interface User {
  id: string;
  name: string;
  email: string;
}

/** Time to wait after the last key press before the search request starts. */
const SEARCH_DEBOUNCE_MS = 150;
/** Medium length request simulation */
const REQUEST_MS = 400;

const allUsers: User[] = [
  { id: "1", name: "Ada Lovelace", email: "ada@example.com" },
  { id: "2", name: "Grace Hopper", email: "grace@example.com" },
  { id: "3", name: "Alan Turing", email: "alan@example.com" },
  { id: "4", name: "Katherine Johnson", email: "katherine@example.com" },
  { id: "5", name: "Linus Torvalds", email: "linus@example.com" },
];

const search = ref("");
const results = ref<User[]>(allUsers);
const loading = ref(false);

let generation = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

/** Simulates a server request that searches the name and the email. */
function fetchUsers(query: string): Promise<User[]> {
  return new Promise(function resolveLater(resolve) {
    setTimeout(function respond() {
      const term = query.trim().toLowerCase();
      resolve(
        allUsers.filter(function matches(user) {
          return (
            user.name.toLowerCase().includes(term) ||
            user.email.toLowerCase().includes(term)
          );
        }),
      );
    }, REQUEST_MS);
  });
}

/** Loads the results for the current query. A late response from an older request is ignored. */
async function load() {
  const requestGeneration = ++generation;
  loading.value = true;

  const response = await fetchUsers(search.value);

  if (requestGeneration !== generation) return;
  results.value = response;
  loading.value = false;
}

watch(search, function onSearchChange() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(load, SEARCH_DEBOUNCE_MS);
});

onBeforeUnmount(function cleanUp() {
  clearTimeout(searchTimer);
  generation++;
});
</script>

<template>
  <div :class="$style.container">
    <N8nInput
      v-model="search"
      size="medium"
      placeholder="Search by name or email"
      aria-label="Search users"
      clearable
    >
      <template #prefix>
        <N8nIcon icon="search" />
      </template>
    </N8nInput>

    <div :aria-busy="loading">
      <ul v-if="results.length > 0" :class="$style.list">
        <li v-for="user in results" :key="user.id" :class="$style.item">
          <N8nText size="small" bold color="text-dark">{{ user.name }}</N8nText>
          <N8nText size="small" color="text-light">{{ user.email }}</N8nText>
        </li>
      </ul>
      <N8nText
        v-else
        tag="p"
        size="small"
        color="text-light"
        :class="$style.empty"
      >
        No users found
      </N8nText>
    </div>
  </div>
</template>

<style module lang="scss">
.container {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
  width: 100%;
  max-width: 480px;
}

.list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  box-shadow: var(--shadow--xs);
}

.item {
  display: flex;
  justify-content: space-between;
  padding: var(--spacing--xs) var(--spacing--sm);
  background-color: var(--background--surface);

  & + & {
    border-top: var(--border);
  }
}

.empty {
  padding: var(--spacing--lg);
  text-align: center;
}
</style>
