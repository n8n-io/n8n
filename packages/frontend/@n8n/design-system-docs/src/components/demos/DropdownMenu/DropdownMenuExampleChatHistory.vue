<script setup lang="ts">
import { computed, ref } from "vue";
import { N8nButton, N8nDropdownMenu, N8nIconButton } from "@n8n/design-system";

const currentSession = "s1";

const sessions = [
  { id: "s1", label: "Agent builder feature proposals", group: "Today" },
  { id: "s2", label: "Summarize support tickets", group: "Today" },
  { id: "s3", label: "Fix Slack node auth", group: "Yesterday" },
  { id: "s4", label: "Generate weekly report", group: "This week" },
  { id: "s5", label: "Classify incoming leads", group: "Older" },
];

const search = ref("");

const items = computed(() => {
  const query = search.value.trim().toLowerCase();
  const matches = sessions.filter((session) =>
    session.label.toLowerCase().includes(query),
  );
  const groups = [...new Set(matches.map((session) => session.group))];
  return groups.flatMap((group) => [
    { id: `group-${group}`, label: group, header: true },
    ...matches
      .filter((session) => session.group === group)
      .map(({ id, label }) => ({ id, label, checked: id === currentSession })),
  ]);
});

const title = sessions.find((session) => session.id === currentSession)?.label;

function onSearch(value: string) {
  search.value = value;
}
</script>

<template>
  <div :class="$style.frame">
    <div :class="$style.dock">
      <header :class="$style.header">
        <div :class="$style.sessionHistory">
          <N8nDropdownMenu
            :items="items"
            searchable
            search-placeholder="Search sessions"
            empty-text="No previous sessions"
            width="calc(var(--spacing--5xl) + var(--spacing--3xl) + var(--spacing--xl))"
            placement="bottom-start"
            @search="onSearch"
          >
            <template #trigger>
              <N8nButton
                variant="ghost"
                size="small"
                icon="history"
                icon-size="large"
                :class="$style.trigger"
                :aria-label="title"
              >
                <span :class="$style.label" :title="title">{{ title }}</span>
              </N8nButton>
            </template>
          </N8nDropdownMenu>
        </div>
        <div :class="$style.actions">
          <N8nIconButton
            icon="list-tree"
            variant="ghost"
            size="small"
            icon-size="large"
            aria-label="View session trace"
          />
          <N8nIconButton
            icon="message-circle-plus"
            variant="ghost"
            size="small"
            icon-size="large"
            aria-label="New session"
          />
          <N8nIconButton
            icon="ellipsis"
            variant="ghost"
            size="small"
            icon-size="large"
            aria-label="More actions"
          />
          <N8nIconButton
            icon="x"
            variant="ghost"
            size="small"
            icon-size="large"
            aria-label="Hide test"
          />
        </div>
      </header>
    </div>
  </div>
</template>

<style module lang="scss">
/** Cancel the right and bottom padding of the demo container so the dock reaches its edges. */
.frame {
  flex: 1;
  align-self: stretch;
  min-width: 0;
  height: 160px;
  margin-right: calc(var(--spacing--xl) * -1);
  margin-bottom: calc(var(--spacing--xl) * -1);
  padding-right: var(--spacing--xl);
  overflow: hidden;
  mask-image: linear-gradient(to bottom, #000 60%, transparent);
}

.dock {
  display: flex;
  flex-direction: column;
  height: 100%;
  border-top: var(--border);
  border-left: var(--border);
  border-right: var(--border);
  border-top-left-radius: var(--radius--lg);
  border-top-right-radius: var(--radius--lg);
  background-color: var(--background--surface);
}

.header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--spacing--2xs);
  padding: var(--spacing--2xs) var(--spacing--xs);
}

.sessionHistory {
  min-width: 0;
}

.trigger {
  min-width: 0;
  max-width: 100%;
  padding-inline: calc((var(--height--sm) - var(--font-size--md)) / 2);

  > div {
    min-width: 0;
  }

  svg {
    flex-shrink: 0;
  }
}

.label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--spacing--4xs);
  min-width: max-content;
  margin-inline-start: auto;
}
</style>
