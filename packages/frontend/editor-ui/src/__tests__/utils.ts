import { within, waitFor } from '@testing-library/vue';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import type { ISettingsState } from '@/Interface';
import { AuthenticationMethod } from '@n8n/api-types';
import { defaultSettings, getTooltip } from '@n8n/frontend-test-utils';

// `mockedStore`, `retry`, `waitAllPromises`, `useEmitters` and `getTooltip` now live in
// `@n8n/frontend-test-utils`, so a module package can reach them. They are re-exported rather
// than codemodded away: `mockedStore` alone has 200+ importers here, and this file stays for the
// helpers below it that are bound to the shell (`ISettingsState`) or to editor-ui's own DOM.
export {
	getTooltip,
	mockedStore,
	retry,
	useEmitters,
	waitAllPromises,
	type Emitter,
	type Emitters,
	type MockedStore,
} from '@n8n/frontend-test-utils';

export const SETTINGS_STORE_DEFAULT_STATE: ISettingsState = {
	initialized: true,
	settings: defaultSettings,
	userManagement: {
		showSetupOnFirstLoad: false,
		smtpSetup: false,
		authenticationMethod: AuthenticationMethod.Email,
		quota: defaultSettings.userManagement.quota,
		passwordMinLength: 8,
	},
	templatesEndpointHealthy: false,
	api: {
		enabled: false,
		latestVersion: 0,
		path: '/',
		swaggerUi: {
			enabled: false,
		},
	},
	ldap: {
		loginLabel: '',
		loginEnabled: false,
	},
	saml: {
		loginLabel: '',
		loginEnabled: false,
	},
	mfa: {
		enabled: false,
	},
	saveDataErrorExecution: 'all',
	saveDataSuccessExecution: 'all',
	saveDataProgressExecution: false,
	saveManualExecutions: false,
};

const openRekaMenuSelector = '[role="combobox"][aria-expanded="true"][aria-controls*="reka-"]';

function chevronTrigger(root: ParentNode): HTMLElement | null {
	const buttons = root.querySelectorAll('button[tabindex="-1"]');
	const button = buttons.item(buttons.length - 1);
	return button instanceof HTMLElement ? button : null;
}

export const getDropdownItems = async (dropdownTriggerParent: HTMLElement) => {
	// An open Reka menu blocks pointer events on the rest of the page.
	// Close that menu only. An Escape with no open menu closes a parent dialog.
	if (document.querySelector(openRekaMenuSelector)) {
		await userEvent.keyboard('{Escape}');
		await waitFor(() => {
			expect(document.querySelector(openRekaMenuSelector)).not.toBeInTheDocument();
		});
	}

	// Callers pass either a parent or the combobox itself. `within` only searches descendants.
	const combobox =
		dropdownTriggerParent.getAttribute('role') === 'combobox'
			? dropdownTriggerParent
			: within(dropdownTriggerParent).getByRole('combobox');

	// Element Plus menus are portaled onto the body. A dialog sets pointer-events: none
	// there, and user-event will not open the menu. Restore the body style after the click
	// so the dialog keeps its modal lock. The menu keeps its own pointer-events so the
	// returned items stay clickable.
	// A click on a combobox input can choose the first option and close the menu.
	// The clear button is the first button when a value is set. The chevron has tabindex -1.
	// A select trigger is the combobox itself.
	const opener =
		combobox instanceof HTMLInputElement
			? (chevronTrigger(dropdownTriggerParent) ?? combobox)
			: combobox;
	const previousPointerEvents = document.body.style.pointerEvents;
	document.body.style.pointerEvents = 'auto';
	try {
		await userEvent.click(opener, {
			pointerEventsCheck: PointerEventsCheckLevel.Never,
		});
	} finally {
		document.body.style.pointerEvents = previousPointerEvents;
	}

	const contentId = combobox.getAttribute('aria-controls');
	if (contentId?.includes('reka-')) {
		const content = await waitFor(() => {
			const node = document.querySelector('[role="listbox"][data-state="open"]');
			expect(node).toBeInTheDocument();
			return node as HTMLElement;
		});
		// The menu is portaled onto the body. Keep it clickable after the dialog lock returns.
		content.style.pointerEvents = 'auto';
		return content.querySelectorAll('[role="option"]');
	}

	const selectTrigger = dropdownTriggerParent.querySelector(
		'.select-trigger[aria-describedby]',
	) as HTMLElement;
	await waitFor(() => expect(selectTrigger).toBeInTheDocument());

	const selectDropdownId = selectTrigger.getAttribute('aria-describedby');
	const selectDropdown = document.getElementById(selectDropdownId as string) as HTMLElement;
	await waitFor(() => expect(selectDropdown).toBeInTheDocument());
	selectDropdown.style.pointerEvents = 'auto';

	return selectDropdown.querySelectorAll('.el-select-dropdown__item');
};

/**
 * Click a teleported select option.
 *
 * A modal sets pointer-events: none on the body. The dialog stylesheet sets
 * pointer-events: auto on .el-popper, so the option receives the click in a
 * browser. jsdom does not apply that rule, and the pointer-events check rejects
 * the click.
 */
export const clickDropdownItem = async (item: Element) => {
	await userEvent.click(item, {
		pointerEventsCheck: PointerEventsCheckLevel.Never,
	});
};

export const getSelectedDropdownValue = async (items: NodeListOf<Element>) => {
	const selectedItem = Array.from(items).find(
		(item) => item.classList.contains('selected') || item.getAttribute('data-state') === 'checked',
	);
	expect(selectedItem).toBeInTheDocument();
	return selectedItem?.querySelector('p')?.textContent?.trim();
};

/**
 * Query version that returns null if not found
 */
export const queryTooltip = () => document.querySelector('.n8n-tooltip');

/**
 * Get a within() wrapper for querying inside the tooltip
 */
export const withinTooltip = () => within(getTooltip());

/**
 * Triggers tooltip hover by dispatching a proper pointermove event.
 * Works with Reka UI tooltips in JSDOM by setting correct pointerType.
 *
 * Automatically finds the actual tooltip trigger element (with data-grace-area-trigger)
 * if the passed element is a parent container.
 *
 * Requires PointerEvent polyfill in setup.ts (already configured).
 *
 * @example
 * const button = getByRole('button');
 * await hoverTooltipTrigger(button);
 * await waitFor(() => expect(getTooltip()).toHaveTextContent('Expected text'));
 */
export const hoverTooltipTrigger = async (element: Element): Promise<void> => {
	// Find actual tooltip trigger - check element, children, then ancestors
	let trigger: Element = element;

	if (element.hasAttribute('data-grace-area-trigger')) {
		trigger = element;
	} else {
		// Check children first
		const childTrigger = element.querySelector('[data-grace-area-trigger]');
		if (childTrigger) {
			trigger = childTrigger;
		} else {
			// Check ancestors
			const ancestorTrigger = element.closest('[data-grace-area-trigger]');
			if (ancestorTrigger) {
				trigger = ancestorTrigger;
			}
		}
	}

	const event = new PointerEvent('pointermove', {
		bubbles: true,
		cancelable: true,
		pointerType: 'mouse',
		clientX: 100,
		clientY: 100,
	});

	trigger.dispatchEvent(event);
	// Allow Vue reactivity and Reka UI to process
	await new Promise((r) => setTimeout(r, 10));
};
