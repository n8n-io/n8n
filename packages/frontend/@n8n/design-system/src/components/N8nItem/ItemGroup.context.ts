import type { ComputedRef, InjectionKey } from 'vue';

import type { ItemGroupElement } from './Item.types';

/** State that `N8nItemGroup` shares with its items. */
export interface ItemGroupContext {
	/** Element of the group. Items render as `li` when it is `ul`. */
	as: ComputedRef<ItemGroupElement>;
	/** True when the group draws the dividers between its direct children. */
	ownsDividers: ComputedRef<boolean>;
}

export const itemGroupContextKey: InjectionKey<ItemGroupContext> = Symbol('N8nItemGroup');
