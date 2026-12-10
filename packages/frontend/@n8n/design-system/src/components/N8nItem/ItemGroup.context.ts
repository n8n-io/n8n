import type { ComputedRef, InjectionKey } from 'vue';

import type { ItemGroupElement } from './Item.types';

/** State that `N8nItemGroup` shares with its items. */
export interface ItemGroupContext {
	/** Element of the group. Items render as `li` when it is `ul`. */
	as: ComputedRef<ItemGroupElement>;
}

export const itemGroupContextKey: InjectionKey<ItemGroupContext> = Symbol('N8nItemGroup');
