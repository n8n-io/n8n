import type { brandIconSet as BrandIconSetType } from './brand-picker-icons';
import type { nodeIconSet as NodeIconSetType } from './node-icons';

/**
 * Cache of the icon sets that load on demand. Each set loads once for the whole app.
 * A new N8nIcon reads a loaded set at once, so it does not render empty for one frame.
 */
export const lazyIconSets: {
	node: typeof NodeIconSetType | null;
	brand: typeof BrandIconSetType | null;
} = { node: null, brand: null };

/** Loads the node icon set once and returns it. */
export async function loadNodeIconSet() {
	lazyIconSets.node ??= (await import('./node-icons')).nodeIconSet;
	return lazyIconSets.node;
}

/** Loads the brand icon set once and returns it. */
export async function loadBrandIconSet() {
	lazyIconSets.brand ??= (await import('./brand-picker-icons')).brandIconSet;
	return lazyIconSets.brand;
}
