<script setup lang="ts">
import { N8nButton, N8nTooltip } from "@n8n/design-system";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  useTemplateRef,
} from "vue";

const MAX_HEIGHT = 240;

const props = withDefaults(
  defineProps<{
    code: string;
    variant?: "ghost" | "contained";
    defaultCollapsed?: boolean;
  }>(),
  { variant: "contained", defaultCollapsed: false },
);

const contentId = useId();
const content = useTemplateRef<HTMLElement>("content");
const expanded = ref(!props.defaultCollapsed);
const collapsible = ref(false);
const copied = ref(false);
const copyFailed = ref(false);
const toggleLabel = computed(() =>
  expanded.value ? "Collapse code" : "Expand code",
);
const copyLabel = computed(() =>
  copyFailed.value
    ? "Copy failed. Try again."
    : copied.value
      ? "Copied to clipboard"
      : "Copy code to clipboard",
);
let observer: ResizeObserver | undefined;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

function measureContent() {
  const pre = content.value?.querySelector("pre");
  collapsible.value = Boolean(
    pre && pre.getBoundingClientRect().height > MAX_HEIGHT,
  );
}

function toggleExpanded() {
  expanded.value = !expanded.value;
}

async function copyCode() {
  clearTimeout(feedbackTimer);
  try {
    await navigator.clipboard.writeText(props.code);
    copied.value = true;
    copyFailed.value = false;
  } catch {
    copied.value = false;
    copyFailed.value = true;
  }
  feedbackTimer = setTimeout(() => {
    copied.value = false;
    copyFailed.value = false;
  }, 2000);
}

onMounted(() => {
  const pre = content.value?.querySelector("pre");
  if (!pre) return;
  observer = new ResizeObserver(measureContent);
  observer.observe(pre);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  clearTimeout(feedbackTimer);
});
</script>

<template>
  <div
    class="not-prose code-block"
    :class="{ 'code-block--contained': variant === 'contained' }"
    :data-collapsible="collapsible ? '' : undefined"
    :data-expanded="expanded ? '' : undefined"
  >
    <div :id="contentId" ref="content" class="code-block-content"><slot /></div>
    <div class="code-block-copy">
      <N8nTooltip :content="copied ? 'Copied!' : 'Copy code'">
        <N8nButton
          variant="ghost"
          size="small"
          :icon="copied ? 'check' : 'copy'"
          icon-only
          :aria-label="copyLabel"
          @click="copyCode"
        />
      </N8nTooltip>
    </div>
    <div v-if="collapsible" class="code-block-toggle">
      <N8nTooltip :content="expanded ? 'Hide code' : 'View code'">
        <N8nButton
          variant="solid"
          size="small"
          :icon="expanded ? 'arrow-up' : 'arrow-down'"
          icon-only
          :aria-label="toggleLabel"
          :aria-controls="contentId"
          :aria-expanded="expanded"
          @click="toggleExpanded"
        />
      </N8nTooltip>
    </div>
  </div>
</template>

<style scoped lang="scss">
/** Darker palette steps keep syntax readable on the light surface. */
.code-block {
  --code-comment: var(--color--neutral-600);
  --code-keyword: var(--color--pink-800);
  --code-string: var(--color--mint-800);
  --code-constant: var(--color--orange-800);
  --code-function: var(--color--purple-700);
  --code-property: var(--color--blue-700);
}

/** Lighter palette steps keep the same syntax roles on the dark surface. */
:global(html[data-theme="dark"] .code-block) {
  --code-comment: var(--color--neutral-400);
  --code-keyword: var(--color--pink-400);
  --code-string: var(--color--mint-300);
  --code-constant: var(--color--orange-300);
  --code-function: var(--color--purple-300);
  --code-property: var(--color--blue-300);
}
.code-block {
  display: block;
  position: relative;
}
.code-block[data-collapsible]:not([data-expanded]) .code-block-content {
  max-height: 8rem;
  overflow: hidden;
  mask-image: linear-gradient(
    to bottom,
    black calc(100% - var(--spacing--4xl)),
    transparent
  );
}
.code-block-toggle {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 1;
  display: flex;
  justify-content: center;
  padding: var(--spacing--xs);
  pointer-events: none;
}
.code-block-toggle :deep(button) {
  pointer-events: auto;
}
.code-block-copy {
  position: absolute;
  top: var(--spacing--xs);
  right: var(--spacing--xs);
  opacity: 0;
  pointer-events: none;
}
.code-block:hover .code-block-copy,
.code-block:focus-within .code-block-copy {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  .code-block-copy {
    opacity: 1;
    pointer-events: auto;
  }
}
.code-block :deep(pre.astro-code),
.code-block :deep(pre.astro-code code) {
  white-space: pre;
  tab-size: 2;
}
.code-block :deep(pre.astro-code) {
  overflow-x: auto;
  font-size: var(--font-size--sm);
  margin: 0;
  padding: var(--spacing--sm);
  padding-right: calc(var(--spacing--sm) * 2 + 32px);
  background-color: transparent !important;
}
.code-block--contained {
  background-color: var(--background--surface);
  border: 1px solid var(--border-color);
  background-clip: padding-box;
  box-shadow: var(--shadow--xs);
  border-radius: var(--radius);
}
</style>
