/** The width of the rail, in px. Matches `$rail-width` in `AppNavigation.vue`. */
export const APP_NAV_RAIL_WIDTH = 48;

/** The width of the rail with item names, in px. Matches `$labeled-rail-width` in `AppNavigation.vue`. */
export const APP_NAV_LABELED_RAIL_WIDTH = 64;

/** The narrowest the user can drag the expanded sidebar, in px. */
export const APP_NAV_SIDEBAR_MIN_WIDTH = 200;

/** The widest the user can drag the expanded sidebar, in px. */
export const APP_NAV_SIDEBAR_MAX_WIDTH = 480;

/**
 * How far past the narrowest width the pointer must go before the sidebar collapses, in px.
 * A short overshoot only stops at the narrowest width, so a slow drag does not collapse it.
 */
export const APP_NAV_SIDEBAR_COLLAPSE_DISTANCE = 64;

/** The default width of the expanded sidebar, in px. Matches `$panel-width` in `AppNavigation.vue`. */
export const APP_NAV_PANEL_WIDTH = 240;

/** How long the floating sidebar stays after the pointer leaves it (ms) */
export const APP_NAV_OVERLAY_CLOSE_DELAY = 250;
