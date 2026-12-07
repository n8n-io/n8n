import { useEventListener } from '@vueuse/core';
import { toValue, type MaybeRefOrGetter } from 'vue';

/**
 * Lets keyboard users reach buttons inside the rows of a searchable `N8nDropdownMenu`.
 * The menu closes on Tab and selects the highlighted row on Enter. This keeps Tab and
 * Enter on the focused control while it has a neighbour to move to.
 */
export function useDropdownMenuItemControls(contentId: MaybeRefOrGetter<string>) {
	useEventListener(
		document,
		'keydown',
		(event: KeyboardEvent) => {
			if (!(event.target instanceof HTMLElement)) return;
			const menu = event.target.closest<HTMLElement>('[data-menu-content]');
			if (menu?.id !== toValue(contentId)) return;

			if (event.key === 'Tab') {
				const focusableElements = [...menu.querySelectorAll<HTMLElement>('*')].filter(
					(element) =>
						element.tabIndex >= 0 && !element.matches(':disabled, [aria-disabled="true"]'),
				);
				const currentIndex = focusableElements.indexOf(event.target);
				const nextIndex = currentIndex + (event.shiftKey ? -1 : 1);

				if (currentIndex >= 0 && focusableElements[nextIndex]) event.stopPropagation();
				return;
			}

			if (event.key === 'Enter' && event.target.closest('button')) event.stopPropagation();
		},
		{ capture: true },
	);
}
