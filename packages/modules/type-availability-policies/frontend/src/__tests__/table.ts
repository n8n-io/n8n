import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';

import { findPopupItem, MENU_ITEM } from './popups';

type GetByTestId = (id: string) => HTMLElement;
export type GetByRole = (role: string, options?: object) => HTMLElement;

/** The trigger of the filter menu of the instance policy table. */
export const accessFilter = (getByRole: GetByRole) =>
	getByRole('button', { name: /^Filter by access/ });

/** The select checkbox of a row of the instance policy table, found by the display name. */
export const rowCheckbox = (getByRole: GetByRole, name: string) =>
	getByRole('checkbox', { name: `Select ${name}` });

/** The checkbox that selects the rows of the current page. */
export const pageCheckbox = (getByRole: GetByRole) =>
	getByRole('checkbox', { name: 'Select all rows on this page' });

/** The header checkbox of a table that shows all its rows on one page. */
export const allRowsCheckbox = (getByRole: GetByRole) =>
	getByRole('checkbox', { name: 'Select all rows' });

/** Opens the tooltip of `trigger`. Reka opens a tooltip on a pointer move from a mouse. */
export function hoverTooltipTrigger(trigger: HTMLElement) {
	trigger.dispatchEvent(
		new PointerEvent('pointermove', {
			bubbles: true,
			pointerType: 'mouse',
			clientX: 1,
			clientY: 1,
		}),
	);
}

/** Cell lookups in the instance policy table, for the row of `defaultName` unless a name is given. */
export function policyTableCells(defaultName: string) {
	const accessCell = (getByTestId: GetByTestId, name = defaultName) =>
		getByTestId(`instance-policy-access-${name}`);

	/** Uses, Workflows and Active workflows: the last three cells of the row. */
	const usageCells = (getByTestId: GetByTestId, name = defaultName) =>
		within(accessCell(getByTestId, name).closest('tr') as HTMLElement)
			.getAllByRole('cell')
			.slice(-3)
			.map((cell) => cell.textContent?.trim());

	/** The Set by cell. The cells before it are the select checkbox, Name and Access. */
	const setByCell = (getByTestId: GetByTestId, name = defaultName) =>
		within(accessCell(getByTestId, name).closest('tr') as HTMLElement).getAllByRole('cell')[3];

	/** Opens the access menu of a row and picks the item with this label. */
	const pickAccess = async (getByTestId: GetByTestId, label: string, name = defaultName) => {
		await userEvent.click(accessCell(getByTestId, name));
		await userEvent.click(await findPopupItem(MENU_ITEM, label));
	};

	/** The content of the Projects cell. */
	const projectsCell = (getByTestId: GetByTestId, name = defaultName) =>
		getByTestId(`instance-policy-projects-${name}`);

	return { accessCell, usageCells, setByCell, pickAccess, projectsCell };
}
