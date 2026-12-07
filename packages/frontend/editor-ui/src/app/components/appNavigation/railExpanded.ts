import { useLocalStorage } from '@vueuse/core';

/** The rail shows each item's name next to its icon. The choice stays across reloads. */
export const isRailExpanded = useLocalStorage<boolean>('appNavigation.railExpanded', true);
