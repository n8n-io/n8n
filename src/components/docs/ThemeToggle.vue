<script setup lang="ts">
import {
  N8nButton,
  N8nDropdownMenu,
  N8nKeyboardShortcut,
  N8nTooltip,
  type DropdownMenuItemProps,
} from "@n8n/design-system";
import { computed, onMounted, onUnmounted, ref } from "vue";

type Theme = "light" | "dark" | "system";

const theme = ref<Theme>("system");
const icons = { system: "monitor", light: "sun", dark: "moon" } as const;
const options = computed<DropdownMenuItemProps<Theme>[]>(() => [
  {
    id: "system",
    label: "System",
    icon: { type: "icon", value: icons.system },
    checked: theme.value === "system",
  },
  {
    id: "light",
    label: "Light",
    icon: { type: "icon", value: icons.light },
    checked: theme.value === "light",
  },
  {
    id: "dark",
    label: "Dark",
    icon: { type: "icon", value: icons.dark },
    checked: theme.value === "dark",
  },
]);

let colorScheme: MediaQueryList | undefined;

function resolvedTheme(): "light" | "dark" {
  return theme.value === "system"
    ? colorScheme?.matches
      ? "dark"
      : "light"
    : theme.value;
}

function applyTheme() {
  const value = resolvedTheme();
  document.documentElement.dataset.theme = value;
  document.body.dataset.theme = value;
}

function setTheme(value: string | boolean) {
  if (value !== "light" && value !== "dark" && value !== "system") return;

  theme.value = value;
  applyTheme();

  try {
    localStorage.setItem("n8n-docs-theme", value);
  } catch {
    /** Keep theme selection usable when storage is blocked. */
  }
}

function handleThemeShortcut(event: KeyboardEvent) {
  if (
    event.key.toLowerCase() !== "d" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.repeat ||
    event.isComposing ||
    event.defaultPrevented
  )
    return;

  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, [role="textbox"]'))
  )
    return;

  event.preventDefault();
  const nextTheme = { system: "light", light: "dark", dark: "system" } as const;
  setTheme(nextTheme[theme.value]);
}

function preserveTheme(event: Event) {
  if (!("newDocument" in event) || !(event.newDocument instanceof Document))
    return;

  const value = resolvedTheme();
  event.newDocument.documentElement.dataset.theme = value;
  event.newDocument.body.dataset.theme = value;
}

onMounted(() => {
  colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
  try {
    const savedTheme = localStorage.getItem("n8n-docs-theme");
    if (savedTheme === "light" || savedTheme === "dark") {
      theme.value = savedTheme;
    }
  } catch {
    /** Use the system theme when storage is blocked. */
  }
  applyTheme();
  colorScheme.addEventListener("change", applyTheme);
  document.addEventListener("keydown", handleThemeShortcut);
  document.addEventListener("astro:before-swap", preserveTheme);
  document.addEventListener("astro:page-load", applyTheme);
});

onUnmounted(() => {
  colorScheme?.removeEventListener("change", applyTheme);
  document.removeEventListener("keydown", handleThemeShortcut);
  document.removeEventListener("astro:before-swap", preserveTheme);
  document.removeEventListener("astro:page-load", applyTheme);
});
</script>

<template>
  <N8nDropdownMenu :items="options" placement="bottom-end" @select="setTheme">
    <template #trigger>
      <N8nTooltip placement="bottom" as-child>
        <template #content>
          <span class="tooltip-content">
            Theme <N8nKeyboardShortcut :keys="['D']" />
          </span>
        </template>
        <N8nButton
          :icon="icons[theme]"
          icon-only
          variant="ghost"
          :aria-label="`Colour theme: ${theme}`"
          aria-keyshortcuts="d"
        />
      </N8nTooltip>
    </template>
  </N8nDropdownMenu>
</template>

<style scoped>
.tooltip-content {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--spacing--2xs);
}
</style>
