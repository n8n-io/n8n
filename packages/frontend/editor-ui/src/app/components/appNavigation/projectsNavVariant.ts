import { useLocalStorage } from '@vueuse/core';
import { computed, ref } from 'vue';

/**
 * Prototype: where the projects live. `panel` lists every project in the Projects panel with
 * its pages under it; `rail` lists every project in the rail, and the panel shows the pages of
 * the open one.
 */
export type ProjectsNavVariant = 'panel' | 'rail';

export const projectsNavVariant = ref<ProjectsNavVariant>('rail');

/** Prototype: the rail shows each item's name next to its icon. */
export const isRailExpanded = useLocalStorage<boolean>('N8N_PROTOTYPE_RAIL_EXPANDED', true);

/**
 * Prototype: what the rail shows without names. `icons` keeps an icon for every favorite and
 * project; `grouped` folds them into one item, whose panel lists them as a tree.
 */
export type CollapsedRailVariant = 'icons' | 'grouped';

export const collapsedRailVariant = useLocalStorage<CollapsedRailVariant>(
	'N8N_PROTOTYPE_COLLAPSED_RAIL',
	'icons',
);

/** Prototype: an unpinned project panel leaves the project's pages beside the rail as icons. */
export const isPanelStripEnabled = useLocalStorage<boolean>('N8N_PROTOTYPE_PANEL_STRIP', true);

/** The favorites and projects sit under one rail item, in the Favorites and projects panel. */
export const isRailGrouped = computed(
	() => collapsedRailVariant.value === 'grouped' && !isRailExpanded.value,
);
