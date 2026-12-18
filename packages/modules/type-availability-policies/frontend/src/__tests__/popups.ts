import { waitFor } from '@testing-library/vue';
import { expect } from 'vitest';

export const MENU_ITEM = '[role="menuitem"],[role="menuitemcheckbox"]';
export const OPTION = '[role="option"]';

// An access menu item shows a help line under its label.
const labelOf = (element: Element) =>
	(element.querySelector('[data-test-id="access-menu-label"]') ?? element).textContent?.trim();

/** Menus and selects render their items in a popup outside the rendered component. */
export function popupLabels(selector: string) {
	return [...document.querySelectorAll(selector)].map(labelOf);
}

export async function findPopupItem(selector: string, label: string) {
	return await waitFor(() => {
		const item = [...document.querySelectorAll(selector)].find(
			(element) => labelOf(element) === label,
		);
		expect(item).toBeDefined();
		return item!;
	});
}
