import { useMutationObserver } from '@vueuse/core';
import { ref, shallowRef, useId, watch } from 'vue';

const actionSelector = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

/** Tracks the rendered actions in a searchable menu's footer slot. */
export function useDropdownFooterNavigation() {
	const footer = ref<HTMLElement | null>(null);
	const actions = shallowRef<HTMLElement[]>([]);
	const activeAction = shallowRef<HTMLElement>();
	const activeId = ref<string>();
	const id = useId();
	let nextActionId = 0;

	const refresh = () => {
		const root = footer.value;
		const menu = root?.closest('[role="menu"]');
		actions.value = root
			? Array.from(root.querySelectorAll<HTMLElement>(actionSelector)).filter(
					(action) =>
						action.closest('[role="menu"]') === menu &&
						action.getAttribute('aria-disabled') !== 'true' &&
						!action.hasAttribute('aria-haspopup') &&
						!action.closest('[hidden], [aria-hidden="true"]') &&
						(action.checkVisibility?.({ visibilityProperty: true }) ?? true),
				)
			: [];
		if (activeAction.value && !actions.value.includes(activeAction.value)) {
			activeAction.value = undefined;
		}
	};

	watch(footer, refresh, { flush: 'post' });
	useMutationObserver(footer, refresh, {
		subtree: true,
		childList: true,
		attributeFilter: ['aria-disabled', 'aria-hidden', 'aria-haspopup', 'hidden', 'role', 'style'],
	});

	watch(
		activeAction,
		(action, previous) => {
			previous?.removeAttribute('data-virtual-highlighted');
			if (action) {
				if (!action.id) action.id = `dropdown-menu-footer-${id}-${nextActionId++}`;
				action.setAttribute('data-virtual-highlighted', '');
			}
			activeId.value = action?.id;
		},
		{ flush: 'sync' },
	);

	return { footer, actions, activeAction, activeId };
}
