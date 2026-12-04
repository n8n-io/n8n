<script setup lang="ts">
import { onMounted, onUnmounted, ref, useId } from "vue";

const managers = ["pnpm", "npm", "yarn", "bun"] as const;
const selected = ref<(typeof managers)[number]>("pnpm");
const id = useId();
const storageKey = "n8n-docs-package-manager";
const changeEvent = "n8n-docs-package-manager-change";

function selectManager(manager: (typeof managers)[number]) {
  selected.value = manager;

  try {
    localStorage.setItem(storageKey, manager);
  } catch {
    /** Keep tabs usable when browser storage is blocked. */
  }

  window.dispatchEvent(new CustomEvent(changeEvent, { detail: manager }));
}

function applyManager(value: unknown) {
  const manager = managers.find((manager) => manager === value);
  if (manager) {
    selected.value = manager;
  }
}

function handleManagerChange(event: Event) {
  if (event instanceof CustomEvent) {
    applyManager(event.detail);
  }
}

function handleStorage(event: StorageEvent) {
  if (event.key === storageKey) {
    applyManager(event.newValue);
  }
}

onMounted(() => {
  window.addEventListener(changeEvent, handleManagerChange);
  window.addEventListener("storage", handleStorage);

  try {
    applyManager(localStorage.getItem(storageKey));
  } catch {
    /** Use the default when browser storage is blocked. */
  }
});

onUnmounted(() => {
  window.removeEventListener(changeEvent, handleManagerChange);
  window.removeEventListener("storage", handleStorage);
});

function handleKeydown(event: KeyboardEvent, index: number) {
  let next = index;
  switch (event.key) {
    case "ArrowRight":
      next = (index + 1) % managers.length;
      break;
    case "ArrowLeft":
      next = (index + managers.length - 1) % managers.length;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = managers.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  const manager = managers[next];
  if (manager) {
    selectManager(manager);
    if (event.currentTarget instanceof HTMLElement) {
      event.currentTarget.parentElement
        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
        [next]?.focus();
    }
  }
}
</script>

<template>
  <div :class="$style.container" class="not-prose docs-demo">
    <div :class="$style.tabs" role="tablist" aria-label="Package manager">
      <button
        v-for="(manager, index) in managers"
        :id="`${id}-${manager}-tab`"
        :key="manager"
        type="button"
        role="tab"
        :aria-controls="`${id}-${manager}-panel`"
        :aria-selected="selected === manager"
        :tabindex="selected === manager ? 0 : -1"
        @click="selectManager(manager)"
        @keydown="handleKeydown($event, index)"
      >
        {{ manager }}
      </button>
    </div>
    <div
      v-for="manager in managers"
      :id="`${id}-${manager}-panel`"
      :key="manager"
      role="tabpanel"
      :aria-labelledby="`${id}-${manager}-tab`"
      :hidden="selected !== manager"
      tabindex="0"
    >
      <slot :name="manager" />
    </div>
  </div>
</template>

<style module lang="scss">
.container {
  overflow: hidden;
  border: 1px solid var(--border-color);
  background-clip: padding-box;
  border-radius: var(--radius);
  background: var(--background--surface);
  box-shadow: var(--shadow--xs);
}

.tabs {
  display: flex;
  align-items: center;
  padding: var(--spacing--2xs);
  gap: 1px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border-color--subtle);
  background-color: var(--background--subtle);

  button {
    display: flex;
    align-items: center;
    border: 1px solid transparent;
    border-radius: var(--radius--xs);
    background: transparent;
    height: var(--height--sm);
    color: var(--text-color--subtle);
    padding: var(--spacing--2xs);
    font-size: var(--font-size--sm);
    cursor: pointer;

    &:hover {
      background: var(--background--hover);
    }

    &[aria-selected="true"] {
      background: var(--background--active);
      color: var(--text-color);
    }
  }
}

.terminal {
  padding-inline: var(--spacing--xs);
  color: var(--text-color--subtle);
  font-family: var(--font-family--monospace);
}

.container button:focus-visible,
.container [role="tabpanel"]:focus-visible {
  outline: 2px solid var(--text-color);
  outline-offset: -2px;
}
</style>
