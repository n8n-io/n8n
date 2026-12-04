<script setup lang="ts">
import {
  N8nButton,
  N8nCommandBar,
  N8nIcon,
  N8nText,
  N8nKeyboardShortcut,
  N8nTooltip,
  type CommandBarItem,
  type CommandBarSection,
  type CommandBarSelectOptions,
  type CommandBarTab,
  type IconName,
} from "@n8n/design-system";
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";

interface SearchPage {
  title: string;
  url: string;
  description: string;
  group: string | null;
}

/** Render the shortcut only after mount because it needs window during setup. */
const mounted = ref(false);
const open = ref(false);
const query = ref("");
const activeTab = ref("all");
const loading = ref(true);
const error = ref("");
const pages = shallowRef<SearchPage[]>([]);
const controller = new AbortController();

/** Icon for each search group. Pages without a group use `file-text`. */
const GROUP_ICONS: Record<string, IconName> = {
  patterns: "layout-template",
  components: "box",
};

/** Icon for single pages that need their own icon. */
const PAGE_ICONS: Record<string, IconName> = {
  "/design.md": "palette",
};

/** Return the icon name for one search result. */
function getPageIcon(page: SearchPage): IconName {
  return PAGE_ICONS[page.url] ?? (page.group ? GROUP_ICONS[page.group] : undefined) ?? "file-text";
}

const tabs = computed<CommandBarTab[]>(() => {
  const result: CommandBarTab[] = [{ id: "all", label: "All" }];
  const seen = new Set<string>();

  for (const page of pages.value) {
    const id = page.group === null ? "root" : `group:${page.group}`;

    if (seen.has(id)) continue;

    seen.add(id);
    result.push({
      id,
      label: page.group
        ? page.group.charAt(0).toUpperCase() + page.group.slice(1)
        : "General",
    });
  }

  return result;
});

const sections = computed<CommandBarSection[]>(() => {
  const groups = new Map<string | null, CommandBarSection>();
  const terms = query.value.trim().toLowerCase().split(/\s+/);

  for (const page of pages.value) {
    const groupId = page.group === null ? "root" : `group:${page.group}`;

    if (activeTab.value !== "all" && activeTab.value !== groupId) continue;

    const text =
      `${page.title} ${page.description} ${page.group ?? ""}`.toLowerCase();

    if (!terms.every((term) => text.includes(term))) continue;

    let section = groups.get(page.group);

    if (!section) {
      section = {
        id: page.group === null ? "root" : `group:${page.group}`,
        title: page.group
          ? page.group.charAt(0).toUpperCase() + page.group.slice(1)
          : "General",
        items: [],
      };
      groups.set(page.group, section);
    }

    section.items.push({
      id: page.url,
      title: page.title,
      description: page.description,
      href: page.url,
      icon: {
        type: "icon",
        value: getPageIcon(page),
      },
    });
  }

  return Array.from(groups.values());
});

/** Check registry data before it becomes search state. */
function isSearchPage(value: unknown): value is SearchPage {
  return (
    typeof value === "object" &&
    value !== null &&
    "title" in value &&
    typeof value.title === "string" &&
    "url" in value &&
    typeof value.url === "string" &&
    value.url.startsWith("/") &&
    !value.url.startsWith("//") &&
    "description" in value &&
    typeof value.description === "string" &&
    "group" in value &&
    (value.group === null || typeof value.group === "string")
  );
}

async function loadPages() {
  loading.value = true;
  error.value = "";

  try {
    const response = await fetch("/registry.json", {
      signal: controller.signal,
    });

    if (!response.ok) throw new Error("Registry request failed");

    const data: unknown = await response.json();

    if (!Array.isArray(data) || !data.every(isSearchPage)) {
      throw new Error("Invalid registry data");
    }

    pages.value = data;
  } catch {
    if (!controller.signal.aborted) {
      error.value = "Search could not load. Try again.";
    }
  } finally {
    loading.value = false;
  }
}

function selectPage(item: CommandBarItem, options: CommandBarSelectOptions) {
  if (!item.href) return;

  open.value = false;

  if (options.newTab) {
    window.open(item.href, "_blank", "noopener,noreferrer");
  } else {
    window.location.assign(item.href);
  }
}

onMounted(() => {
  mounted.value = true;
});
onMounted(loadPages);
onUnmounted(() => controller.abort());
</script>

<template>
  <button class="search" @click="open = true">
    <N8nIcon icon="search" color="text-light" aria-hidden="true" />
    <N8nText step="sm" color="text-light">Search</N8nText>
    <N8nKeyboardShortcut
      v-if="mounted"
      class="search-shortcut"
      :keys="['K']"
      meta-key
    />
  </button>
  <N8nCommandBar
    v-model:open="open"
    v-model:query="query"
    v-model:active-tab="activeTab"
    :tabs="tabs"
    :sections="sections"
    :is-loading="loading"
    placeholder="Search docs, goto page..."
    @select="selectPage"
  />
</template>

<style scoped lang="scss">
@use "@n8n/design-system/css/mixins/_focus.scss" as focus;

.tooltip-content {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--spacing--2xs);
}
.search {
  appearance: none;
  box-sizing: border-box;
  width: auto;
  align-self: stretch;
  height: var(--height--md);
  background-color: var(--background--surface);
  border: var(--border);
  background-clip: padding-box;
  box-shadow: var(--shadow--xs);
  border-radius: var(--radius);
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: var(--spacing--2xs);
  padding-inline: var(--spacing--3xs);
  padding-inline-start: var(--spacing--xs);
  margin-inline: calc(var(--spacing--2xs) * -1);

  .search-shortcut {
    margin-inline-start: auto;
  }

  &:hover {
    border-color: var(--border-color--strong);
  }

  &:focus-visible {
    @include focus.focus-ring-with-border;
  }
}
</style>
