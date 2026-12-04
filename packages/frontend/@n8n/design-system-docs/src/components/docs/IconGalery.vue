<script setup lang="ts">
import {
  N8nIcon,
  N8nInput,
  updatedIconSet,
  type IconName,
} from "@n8n/design-system";
import { computed, ref } from "vue";

const query = ref("");
const message = ref("");
const iconNames = Object.keys(updatedIconSet).sort();
const usefulIconGroups = {
  search: ["search", "settings"],
  arrows: ["arrow-up", "arrow-down", "arrow-left", "arrow-right"],
  navigation: ["chevron-up", "chevron-down", "chevron-left", "chevron-right"],
  actions: [
    "plus",
    "minus",
    "check",
    "x",
    "copy",
    "pencil",
    "download",
    "upload",
  ],
  status: ["status-error", "status-warning"],
} satisfies Record<string, IconName[]>;
const usefulIcons = Object.values(usefulIconGroups).flat();

const filteredIcons = computed(() => {
  const search = query.value.trim().toLowerCase();

  if (!search) return usefulIcons;

  const terms = search.split(/\s+/);

  return iconNames.filter((name) => terms.every((term) => name.includes(term)));
});

async function copyIcon(name: string) {
  message.value = "";

  try {
    await navigator.clipboard.writeText(`<N8nIcon icon="${name}" />`);
    message.value = `Copied ${name}.`;
  } catch {
    message.value =
      "Could not copy. Check your browser clipboard permissions and try again.";
  }
}
</script>

<template>
  <section class="icon-gallery" aria-label="Icon gallery">
    <N8nInput
      v-model="query"
      aria-label="Search icons"
      placeholder="Search icons…"
      clearable
    />
    <div v-if="filteredIcons.length" class="gallery-grid">
      <button
        v-for="name in filteredIcons"
        :key="name"
        type="button"
        class="icon-cell"
        :aria-label="`Copy ${name} icon component`"
        :title="`Copy ${name} icon component`"
        @click="copyIcon(name)"
      >
        <N8nIcon :icon="name" :size="16" aria-hidden="true" />
        <span class="icon-name">{{ name }}</span>
      </button>
    </div>
    <p v-else class="empty-state">
      No icons match “{{ query }}”. Try another name.
    </p>
  </section>
</template>

<style scoped lang="scss">
@use "@n8n/design-system/css/mixins/_focus" as focus;

.icon-gallery {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
}

.gallery-summary {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--spacing--2xs);
  color: var(--text-color--subtler);
  font-size: var(--font-size--sm);
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(
    auto-fit,
    minmax(min(100%, max(132px, calc((100% - 4px) / 5))), 1fr)
  );
  gap: 1px;
  border: 1px solid var(--border-color--subtle);
  border-radius: var(--radius);
  background-color: var(--border-color--subtle);
  background-clip: padding-box;
  box-shadow: var(--shadow--xs);
  overflow: hidden;
}

.icon-cell {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--spacing--sm);
  min-width: 0;
  min-height: 120px;
  padding: var(--spacing--sm);
  border: 0;
  background: var(--background--surface);
  color: var(--text-color);
  font: inherit;
  cursor: pointer;

  &:hover {
    background: var(--background--subtle);
  }

  &:focus-visible {
    position: relative;
    z-index: 1;
    @include focus.focus-ring;
  }
}

.icon-name {
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: var(--font-size--2xs);
  text-align: center;
  font-family: var(--font-family--monospace);
  color: var(--text-color--subtler);
}

.empty-state {
  padding: var(--spacing--xl);
  text-align: center;
  color: var(--text-color--subtler);
}
</style>
