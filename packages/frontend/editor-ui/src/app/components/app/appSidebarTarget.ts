import { shallowRef } from 'vue';

/**
 * The element of the open layout that holds the navigation. The app renders one navigation and
 * teleports it into this element. A change of layout then moves the navigation and does not
 * mount it again, so the rail does not draw its items again.
 */
export const appSidebarTarget = shallowRef<HTMLElement | null>(null);
