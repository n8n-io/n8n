<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";

const props = defineProps<{
  headings: { depth: number; slug: string; text: string }[];
}>();

const sections = computed(() => props.headings);
const active = ref("");
const open = ref(false);
let scrollRoot: Element | null = null;

/** Track headings within the main scroll container. */
function updateActive() {
  const top = scrollRoot?.getBoundingClientRect().top ?? 0;
  let current = sections.value[0]?.slug ?? "";

  for (const heading of sections.value) {
    const element = document.getElementById(heading.slug);
    if (element && element.getBoundingClientRect().top <= top + 100)
      current = heading.slug;
  }

  active.value = current;
}

function connect() {
  scrollRoot?.removeEventListener("scroll", updateActive);
  scrollRoot = document.querySelector(".main-inner");
  scrollRoot?.addEventListener("scroll", updateActive, { passive: true });
  updateActive();
}

function closeOnFocusLeave(event: FocusEvent) {
  if (
    event.currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  )
    return;

  open.value = false;
}

function navigate(slug: string) {
  open.value = false;
  const heading = document.getElementById(slug);
  if (!heading) return;
  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  heading.scrollIntoView({
    block: "start",
    behavior: reduceMotion ? "instant" : "smooth",
  });
  history.pushState(null, "", `#${encodeURIComponent(slug)}`);
  heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
  active.value = slug;
}

onMounted(() => {
  connect();
  document.addEventListener("astro:page-load", connect);
});

onUnmounted(() => {
  scrollRoot?.removeEventListener("scroll", updateActive);
  document.removeEventListener("astro:page-load", connect);
});
</script>

<template>
  <div
    v-if="sections.length"
    :class="$style.toc"
    @mouseenter="open = true"
    @mouseleave="open = false"
    @focusin="open = true"
    @focusout="closeOnFocusLeave"
    @keydown.esc.stop.prevent="open = false"
  >
    <nav
      :class="$style['toc-trigger']"
      aria-label="Page section markers"
      @keydown.esc="open = false"
    >
      <a
        v-for="heading in sections"
        :key="heading.slug"
        :class="$style['toc-marker-link']"
        :href="`#${heading.slug}`"
        :aria-label="heading.text"
        :aria-current="active === heading.slug ? 'location' : undefined"
        @click.prevent="navigate(heading.slug)"
      >
        <span
          :class="[
            $style['toc-marker'],
            { [$style['is-active']]: active === heading.slug },
          ]"
          :style="{
            width: `max(var(--spacing--3xs), calc(var(--spacing--md) - ${heading.depth - 1} * var(--spacing--4xs)))`,
          }"
        />
      </a>
    </nav>
    <Transition
      :enter-active-class="$style['toc-panel-enter-active']"
      :enter-from-class="$style['toc-panel-enter-from']"
      :leave-active-class="$style['toc-panel-leave-active']"
      :leave-to-class="$style['toc-panel-leave-to']"
    >
      <div v-if="open" :class="$style['toc-panel']">
        <nav :class="$style['toc-links']" aria-label="On this page">
          <a
            v-for="heading in sections"
            :key="heading.slug"
            :href="`#${heading.slug}`"
            :aria-current="active === heading.slug ? 'location' : undefined"
            :style="{
              paddingInlineStart: `calc(${heading.depth - 1} * var(--spacing--xs))`,
            }"
            @click.prevent="navigate(heading.slug)"
            >{{ heading.text }}</a
          >
        </nav>
      </div>
    </Transition>
  </div>
</template>

<style module lang="scss">
@use "@n8n/design-system/css/mixins/focus" as focus;

.toc {
  position: absolute;
  inset-inline-end: var(--spacing--4xs);
  top: 50%;
  transform: translateY(-50%);
  z-index: 10;
}

.toc-trigger {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0;
  width: calc(var(--spacing--md) + var(--spacing--xs) * 2);
  box-sizing: border-box;
  padding: var(--spacing--3xs) 0;
  max-height: 70vh;
  overflow-y: auto;
  border: 0;
  border-radius: var(--radius--sm);
  background: transparent;
  cursor: pointer;
}

.toc-marker-link {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  width: calc(var(--spacing--md) + var(--spacing--xs) * 2);
  height: var(--spacing--sm);
  padding-inline: var(--spacing--xs);
  box-sizing: border-box;
}

.toc-marker {
  display: block;
  flex-shrink: 0;
  height: var(--spacing--5xs);
  border-radius: var(--radius--4xs);
  background: var(--border-color);
}

.toc-marker.is-active {
  background: var(--text-color);
}
.toc-marker-link {
  @include focus.focus-visible-ring;
}

.toc-panel {
  position: absolute;
  inset-inline-end: 0;
  top: 50%;
  translate: 0 -50%;
  width: 16rem;
  max-height: 70vh;
  overflow-y: auto;
  border: 1px solid var(--border-color);
  background-clip: padding-box;
  border-radius: var(--radius--md);
  background: var(--background--surface);
  box-shadow: var(--shadow--xs);
}

.toc-panel-enter-active,
.toc-panel-leave-active {
  transition:
    transform var(--duration--snappy) var(--easing--ease-out),
    opacity var(--duration--snappy) var(--easing--ease-out);
}

.toc-panel-enter-from,
.toc-panel-leave-to {
  opacity: 0;
  transform: translateX(var(--spacing--sm));
}

.toc-panel-leave-active {
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .toc-panel-enter-active,
  .toc-panel-leave-active {
    transition: none;
  }
}

.toc-links {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--2xs);
  padding: var(--spacing--xs);
}

.toc-links a {
  color: var(--text-color--subtle, var(--text-color));
  text-decoration: none;
  font-size: var(--font-size--sm);
  line-height: var(--line-height--xl);
  border-radius: var(--radius);

  @include focus.focus-visible-ring;
}

.toc-links a[aria-current],
.toc-links a:hover {
  color: var(--color--primary);
}

@media (width < 64rem) {
  .toc {
    display: none;
  }
}
</style>
