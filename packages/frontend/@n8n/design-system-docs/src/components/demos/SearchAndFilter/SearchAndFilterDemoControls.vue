<script setup lang="ts">
import { ref } from "vue";
import {
  N8nCheckbox,
  N8nSelect2,
  N8nSwitch2,
  N8nText,
} from "@n8n/design-system";

type Status = "all" | "published" | "draft";
type Tag = "sales" | "finance" | "ops";

const statuses: Array<{ value: Status; label: string }> = [
  { value: "all", label: "Any status" },
  { value: "published", label: "Published" },
  { value: "draft", label: "Draft" },
];

const tags: Array<{ id: Tag; name: string }> = [
  { id: "sales", name: "Sales" },
  { id: "finance", name: "Finance" },
  { id: "ops", name: "Operations" },
];

const status = ref<Status>("all");
/** An empty list matches all tags. */
const selectedTags = ref<Tag[]>([]);
const onlyMine = ref(false);

/** Adds the tag to the filter, or removes it. The user can select more than one tag. */
function setTag(tag: Tag, checked: boolean) {
  const others = selectedTags.value.filter(function isOtherTag(item) {
    return item !== tag;
  });
  selectedTags.value = checked ? [...others, tag] : others;
}
</script>

<template>
  <div :class="$style.form">
    <div :class="$style.group">
      <label for="search-and-filter-controls-status">Status</label>
      <N8nSelect2
        id="search-and-filter-controls-status"
        v-model="status"
        :items="statuses"
        size="large"
      />
      <N8nText size="xsmall" color="text-light">
        One value from a short list
      </N8nText>
    </div>

    <fieldset :class="[$style.group, $style.fieldset]">
      <legend :class="$style.legend">Tags</legend>
      <N8nCheckbox
        v-for="item in tags"
        :id="`search-and-filter-controls-tag-${item.id}`"
        :key="item.id"
        :label="item.name"
        :model-value="selectedTags.includes(item.id)"
        @update:model-value="setTag(item.id, $event === true)"
      />
      <N8nText size="xsmall" color="text-light">More than one value</N8nText>
    </fieldset>

    <div :class="$style.group">
      <N8nSwitch2
        id="search-and-filter-controls-only-mine"
        v-model="onlyMine"
        label="Only my workflows"
      />
      <N8nText size="xsmall" color="text-light">One on/off condition</N8nText>
    </div>
  </div>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 280px;
  padding: var(--spacing--sm);
  border: var(--border);
  border-radius: var(--radius);
  background-color: var(--background--surface);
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
  align-items: flex-start;
  gap: var(--spacing--3xs);
  width: 100%;
  font-size: var(--font-size--2xs);
  color: var(--color--text);
}
</style>
