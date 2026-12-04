<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  N8nButton,
  N8nCheckbox,
  N8nIcon,
  N8nInput,
  N8nLink,
  N8nPopover,
  N8nSelect2,
  N8nSwitch2,
  N8nText,
} from "@n8n/design-system";

type Status = "all" | "published" | "draft";
type Tag = "sales" | "finance" | "ops";

interface Workflow {
  id: string;
  name: string;
  status: Exclude<Status, "all">;
  tag: Tag;
  isMine: boolean;
}

interface Filters {
  status: Status;
  /** An empty list matches all tags. */
  tags: Tag[];
  onlyMine: boolean;
}

interface Query extends Filters {
  search: string;
}

function defaultFilters(): Filters {
  return { status: "all", tags: [], onlyMine: false };
}

/** Time to wait after the last key press before the search request starts. */
const SEARCH_DEBOUNCE_MS = 150;
/** Medium length request simulation */
const REQUEST_MS = 400;

const allWorkflows: Workflow[] = [
  {
    id: "1",
    name: "Lead enrichment",
    status: "published",
    tag: "sales",
    isMine: true,
  },
  {
    id: "2",
    name: "Weekly report",
    status: "published",
    tag: "ops",
    isMine: false,
  },
  {
    id: "3",
    name: "Slack alerts for failed runs",
    status: "draft",
    tag: "ops",
    isMine: true,
  },
  {
    id: "4",
    name: "Sync contacts to CRM",
    status: "published",
    tag: "sales",
    isMine: false,
  },
  {
    id: "5",
    name: "Invoice reminder",
    status: "draft",
    tag: "finance",
    isMine: true,
  },
  {
    id: "6",
    name: "Support ticket triage",
    status: "published",
    tag: "ops",
    isMine: false,
  },
];

const tags: Array<{ id: Tag; name: string }> = [
  { id: "sales", name: "Sales" },
  { id: "finance", name: "Finance" },
  { id: "ops", name: "Operations" },
];

const statuses: Array<{ value: Status; label: string }> = [
  { value: "all", label: "Any status" },
  { value: "published", label: "Published" },
  { value: "draft", label: "Draft" },
];

const search = ref("");
const filters = ref<Filters>(defaultFilters());
const results = ref<Workflow[]>(allWorkflows);
const loading = ref(false);

let generation = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const activeFilterCount = computed(function countActiveFilters() {
  const { status, tags: selectedTags, onlyMine } = filters.value;
  return [status !== "all", selectedTags.length > 0, onlyMine].filter(Boolean)
    .length;
});

const hasFilters = computed(function hasActiveFilters() {
  return activeFilterCount.value > 0;
});

/** The dot shows only by color, so the accessible name carries the active filter count. */
const filterButtonLabel = computed(function getFilterButtonLabel() {
  return hasFilters.value
    ? `Filters (${activeFilterCount.value} active)`
    : "Filters";
});

/** Simulates a server request. The server does the filtering and returns after a delay. */
function fetchWorkflows(query: Query): Promise<Workflow[]> {
  return new Promise(function resolveLater(resolve) {
    setTimeout(function respond() {
      const term = query.search.trim().toLowerCase();
      resolve(
        allWorkflows.filter(function matches(workflow) {
          return (
            workflow.name.toLowerCase().includes(term) &&
            (query.status === "all" || workflow.status === query.status) &&
            (query.tags.length === 0 || query.tags.includes(workflow.tag)) &&
            (!query.onlyMine || workflow.isMine)
          );
        }),
      );
    }, REQUEST_MS);
  });
}

/**
 * Loads the results for the current query. The old results stay on screen until the new
 * results arrive. A late response from an older request is ignored.
 */
async function load() {
  const requestGeneration = ++generation;
  loading.value = true;

  const response = await fetchWorkflows({
    search: search.value,
    ...filters.value,
  });

  if (requestGeneration !== generation) return;
  results.value = response;
  loading.value = false;
}

/** Adds the tag to the filter, or removes it. The user can select more than one tag. */
function setTag(tag: Tag, checked: boolean) {
  const selected = filters.value.tags.filter(function isOtherTag(item) {
    return item !== tag;
  });
  filters.value.tags = checked ? [...selected, tag] : selected;
}

/** Sets all filters back to their default values. */
function resetFilters() {
  filters.value = defaultFilters();
}

watch(search, function onSearchChange() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(load, SEARCH_DEBOUNCE_MS);
});

watch(
  filters,
  function onFilterChange() {
    clearTimeout(searchTimer);
    void load();
  },
  { deep: true },
);

onBeforeUnmount(function cleanUp() {
  clearTimeout(searchTimer);
  generation++;
});
</script>

<template>
  <div :class="$style.container">
    <div :class="$style.toolbar">
      <N8nInput
        v-model="search"
        :class="$style.search"
        size="medium"
        placeholder="Search workflows"
        aria-label="Search workflows"
        clearable
      >
        <template #prefix>
          <N8nIcon icon="search" />
        </template>
      </N8nInput>

      <N8nPopover side="bottom" align="end" width="280px">
        <template #trigger>
          <N8nButton
            variant="outline"
            icon="funnel"
            icon-only
            size="medium"
            :aria-label="filterButtonLabel"
            :class="$style.filterButton"
          >
            <template v-if="hasFilters" #default>
              <span :class="$style.filterDot" aria-hidden="true" />
            </template>
          </N8nButton>
        </template>
        <template #content>
          <div :class="$style.form">
            <div :class="$style.group">
              <label for="search-and-filter-usage-status">Status</label>
              <N8nSelect2
                id="search-and-filter-usage-status"
                v-model="filters.status"
                :items="statuses"
                size="large"
              />
            </div>
            <fieldset :class="[$style.group, $style.fieldset]">
              <legend :class="$style.legend">Tags</legend>
              <N8nCheckbox
                v-for="item in tags"
                :id="`search-and-filter-usage-tag-${item.id}`"
                :key="item.id"
                :label="item.name"
                :model-value="filters.tags.includes(item.id)"
                @update:model-value="setTag(item.id, $event === true)"
              />
            </fieldset>
            <N8nSwitch2
              id="search-and-filter-usage-only-mine"
              v-model="filters.onlyMine"
              label="Only my workflows"
            />
            <N8nButton
              v-if="hasFilters"
              variant="ghost"
              size="small"
              label="Reset filters"
              @click="resetFilters"
            />
          </div>
        </template>
      </N8nPopover>
    </div>

    <N8nText v-if="hasFilters" tag="p" size="small" color="text-light">
      Some workflows may be hidden since filters are applied.
      <N8nLink size="small" @click="resetFilters">Remove filters</N8nLink>
    </N8nText>

    <div :aria-busy="loading">
      <ul v-if="results.length > 0" :class="$style.list">
        <li v-for="workflow in results" :key="workflow.id" :class="$style.item">
          <N8nText size="small" bold color="text-dark">{{
            workflow.name
          }}</N8nText>
          <N8nText size="small" color="text-light">
            {{ workflow.status === "published" ? "Published" : "Draft" }}
          </N8nText>
        </li>
      </ul>
      <N8nText
        v-else
        tag="p"
        size="small"
        color="text-light"
        :class="$style.empty"
      >
        No workflows found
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

.toolbar {
  display: flex;
  gap: var(--spacing--2xs);
}

.search {
  flex: 1;
}

.filterButton {
  position: relative;
}

.filterDot {
  position: absolute;
  inset-block-start: var(--spacing--5xs);
  inset-inline-end: var(--spacing--5xs);
  width: var(--spacing--3xs);
  height: var(--spacing--3xs);
  border-radius: 50%;
  background-color: var(--background--brand);
  outline: 1px solid var(--background--surface);
  pointer-events: none;
}

.form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--spacing--sm);
  padding: var(--spacing--sm);
}

.fieldset {
  margin: 0;
  padding: 0;
  border: 0;
}

.legend {
  padding: 0;
  margin-bottom: var(--spacing--3xs);
}

.group {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
  width: 100%;
  font-size: var(--font-size--2xs);
  color: var(--color--text);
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
