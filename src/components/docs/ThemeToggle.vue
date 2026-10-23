<script setup lang="ts">
import { N8nSegmentControl, type SegmentOption } from "@n8n/design-system";
import { onMounted, onUnmounted, ref } from "vue";

type Theme = "light" | "dark";

const theme = ref<Theme>("light");
const options: SegmentOption<Theme>[] = [
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
];

let observer: MutationObserver | undefined;
let colorScheme: MediaQueryList | undefined;

function syncSystemTheme() {
  let preferredTheme: Theme = colorScheme?.matches ? "dark" : "light";

  try {
    const savedTheme = localStorage.getItem("n8n-docs-theme");
    if (savedTheme === "light" || savedTheme === "dark") {
      preferredTheme = savedTheme;
    }
  } catch {
    /** Use the system theme when storage is blocked. */
  }

  document.documentElement.dataset.theme = preferredTheme;
  document.body.dataset.theme = preferredTheme;
  syncTheme();
}

function syncTheme() {
  theme.value =
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function setTheme(value: string | boolean) {
  if (value !== "light" && value !== "dark") return;

  theme.value = value;
  document.documentElement.dataset.theme = value;
  document.body.dataset.theme = value;

  try {
    localStorage.setItem("n8n-docs-theme", value);
  } catch {
    /** Keep theme selection usable when storage is blocked. */
  }
}

function preserveTheme(event: Event) {
  if (!("newDocument" in event) || !(event.newDocument instanceof Document))
    return;

  event.newDocument.documentElement.dataset.theme = theme.value;
  event.newDocument.body.dataset.theme = theme.value;
}

onMounted(() => {
  colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
  syncSystemTheme();
  colorScheme.addEventListener("change", syncSystemTheme);
  observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  document.addEventListener("astro:before-swap", preserveTheme);
  document.addEventListener("astro:page-load", syncTheme);
});

onUnmounted(() => {
  colorScheme?.removeEventListener("change", syncSystemTheme);
  observer?.disconnect();
  document.removeEventListener("astro:before-swap", preserveTheme);
  document.removeEventListener("astro:page-load", syncTheme);
});
</script>

<template>
  <N8nSegmentControl
    :model-value="theme"
    :options="options"
    aria-label="Colour theme"
    @update:model-value="setTheme"
  />
</template>
