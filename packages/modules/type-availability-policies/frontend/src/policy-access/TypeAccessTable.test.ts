import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';

import TypeAccessTable, { type TypeAccessTableRow } from './TypeAccessTable.vue';
import {
	INSTANCE_ACCESS_OPTIONS,
	OPT_IN_ACCESS_OPTIONS,
	PROJECT_ACCESS_OPTIONS,
} from './accessOptions';
import { findPopupItem, MENU_ITEM, OPTION, popupLabels } from '../__tests__/popups';
import { FINANCE } from '../__tests__/projects';
import { accessFilter, pageCheckbox, rowCheckbox } from '../__tests__/table';

const row = (
	name: string,
	displayName: string,
	access: TypeAccessTableRow['access'] = 'allow',
	editable = true,
	usage: TypeAccessTableRow['usage'] = null,
): TypeAccessTableRow => ({
	name,
	displayName,
	access,
	matchedRuleId: null,
	editable,
	options: INSTANCE_ACCESS_OPTIONS,
	checking: false,
	icon: { type: 'icon', name: 'key-round' },
	usage,
});

const ROWS = [
	row('bitlyApi', 'Bitly API', 'deny'),
	row('airtableApi', 'Airtable API'),
	row('notionApi', 'Notion API'),
];

// Use read-only rows so pagination tests do not mount an access menu for each row.
const paginationRows = (count: number) =>
	Array.from({ length: count }, (_, index) =>
		row(`type${index}`, `Type ${String(index).padStart(2, '0')}`, 'delegate', false),
	);

// Two pages of rows that the admin can change, plus a read-only row and a restricted row.
const TWO_PAGES = [
	...Array.from({ length: 30 }, (_, index) =>
		row(`type${index}`, `Type ${String(index).padStart(2, '0')}`),
	),
	row('readOnly', 'Read only', 'delegate', false),
	row('restricted', 'Restricted type', 'deny'),
];

const renderTable = createComponentRenderer(TypeAccessTable);

const setup = (rows = ROWS, props: Partial<InstanceType<typeof TypeAccessTable>['$props']> = {}) =>
	renderTable({
		pinia: createTestingPinia(),
		props: {
			rows,
			loading: false,
			kind: 'credential',
			...props,
		},
	});

const rowOf = (getByTestId: (id: string) => HTMLElement, displayName: string) =>
	within(getByTestId('instance-policy-table'))
		.getAllByRole('row')
		.find((tableRow) => tableRow.textContent?.includes(displayName))!;

const accessTrigger = (getByTestId: (id: string) => HTMLElement, name: string) =>
	getByTestId(`instance-policy-access-${name}`);

const openFilter = async (getByRole: (role: string, options?: object) => HTMLElement) =>
	await userEvent.click(accessFilter(getByRole));

const rowNames = (container: HTMLElement) =>
	Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'), (tableRow) =>
		tableRow.cells[1]?.textContent?.trim(),
	);

describe('TypeAccessTable source filter', () => {
	const COMMUNITY_ROWS = [
		row('n8n-nodes-base.slack', 'Slack'),
		{ ...row('n8n-nodes-mcp.mcpClient', 'MCP Client', 'deny'), community: { installed: true } },
		{
			...row('n8n-nodes-browserless.browserless', 'Browserless', 'deny'),
			community: { installed: false, displayName: 'Browserless' },
		},
	] satisfies TypeAccessTableRow[];

	const setupSource = (showSource = true) => setup(COMMUNITY_ROWS, { showSource });

	const pick = async (
		getByRole: (role: string, options?: object) => HTMLElement,
		label: string,
	) => {
		await openFilter(getByRole);
		await userEvent.click(await findPopupItem(MENU_ITEM, label));
	};

	it('shows the installed rows only, with a subtitle on the community row', () => {
		const { getByTestId, queryByTestId } = setupSource();

		expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
			'MCP ClientCommunity node',
			'Slack',
		]);
		expect(queryByTestId('instance-policy-community-n8n-nodes-base.slack')).not.toBeInTheDocument();
	});

	it('counts the options of each section with the choice in the other section', async () => {
		const { getByRole } = setupSource();

		await openFilter(getByRole);
		expect(popupLabels(MENU_ITEM)).toEqual([
			'All (2)',
			'Allowed (1)',
			'Projects decide (0)',
			'Restricted (1)',
			'All (2)',
			'Built-in (1)',
			'Community (1)',
		]);

		await userEvent.click(await findPopupItem(MENU_ITEM, 'Community (1)'));
		await openFilter(getByRole);

		expect(popupLabels(MENU_ITEM).slice(0, 4)).toEqual([
			'All (1)',
			'Allowed (0)',
			'Projects decide (0)',
			'Restricted (1)',
		]);
	});

	it('combines the access and the source, and names both on the filter button', async () => {
		const { getByTestId, getByRole } = setupSource();

		await pick(getByRole, 'Restricted (1)');
		await pick(getByRole, 'Community (1)');

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['MCP ClientCommunity node']),
		);
		expect(accessFilter(getByRole)).toHaveTextContent('Restricted · Community (1)');
	});

	it('shows a node that is not installed only when a search names it, outside Built-in', async () => {
		const { getByTestId, getByRole, getByPlaceholderText, queryByTestId } = setupSource();

		await userEvent.type(getByPlaceholderText('Search credentials'), 'browserless');

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'BrowserlessCommunity node · Not installed',
			]),
		);
		await openFilter(getByRole);
		expect(popupLabels(MENU_ITEM).slice(4)).toEqual(['All (1)', 'Built-in (0)', 'Community (1)']);
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Built-in (0)'));
		await waitFor(() => expect(queryByTestId('instance-policy-no-match')).toBeInTheDocument());
	});

	it('has no Source section without the prop', async () => {
		const { getByRole } = setupSource(false);

		expect(accessFilter(getByRole)).toHaveAccessibleName('Filter by access');
		await openFilter(getByRole);

		expect(popupLabels(MENU_ITEM)).toEqual([
			'All (2)',
			'Allowed (1)',
			'Projects decide (0)',
			'Restricted (1)',
		]);
	});
});

describe('TypeAccessTable', () => {
	it('lists the rows sorted by name', () => {
		const { getByTestId } = setup();

		expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
			'Airtable API',
			'Bitly API',
			'Notion API',
		]);
	});

	it('filters the rows by display name or type name', async () => {
		const { getByTestId, getByPlaceholderText } = setup();

		await userEvent.type(getByPlaceholderText('Search credentials'), 'notionapi');

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['Notion API']),
		);
	});

	it('counts the rows of each access value in the filter', async () => {
		const { getByRole } = setup();

		await openFilter(getByRole);

		expect(await findPopupItem(MENU_ITEM, 'All (3)')).toBeInTheDocument();
		expect(await findPopupItem(MENU_ITEM, 'Allowed (2)')).toBeInTheDocument();
		expect(await findPopupItem(MENU_ITEM, 'Restricted (1)')).toBeInTheDocument();
		expect(await findPopupItem(MENU_ITEM, 'Projects decide (0)')).toBeInTheDocument();
	});

	it('shows only the rows with the chosen access value', async () => {
		const { getByTestId, getByRole } = setup();

		await openFilter(getByRole);
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted (1)'));

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['Bitly API']),
		);
	});

	it('sorts on the Access column', async () => {
		const { getByTestId, getByRole } = setup();

		await userEvent.click(getByRole('button', { name: 'Access' }));

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'Airtable API',
				'Notion API',
				'Bitly API',
			]),
		);
	});

	it('keeps the names A to Z inside each access group when the Access sort is reversed', async () => {
		const { getByTestId, getByRole } = setup([...ROWS, row('zoomApi', 'Zoom API', 'deny')]);

		await userEvent.click(getByRole('button', { name: 'Access' }));
		await userEvent.click(getByRole('button', { name: 'Access' }));

		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'Bitly API',
				'Zoom API',
				'Airtable API',
				'Notion API',
			]),
		);
	});

	it('sorts from the keyboard, from the column headers that follow the access filter', async () => {
		const { container, getByTestId, getByRole } = setup();
		const filter = accessFilter(getByRole);
		const firstRow = getByTestId('instance-policy-open-airtableApi');
		const follows = (a: Node, b: Node) =>
			Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

		// The tab order is the DOM order, so the test lists what Tab reaches between.
		const reachedBetween = Array.from(
			container.querySelectorAll<HTMLElement>(
				'button, input, select, textarea, a[href], [tabindex]',
			),
		).filter(
			(element) => element.tabIndex >= 0 && follows(filter, element) && follows(element, firstRow),
		);
		const headers = ['Name', 'Access', 'Uses', 'Workflows', 'Active workflows'];
		// The page checkbox comes before the sort headers, and the checkbox of the first row after them.
		expect(reachedBetween).toEqual([
			getByRole('checkbox', { name: 'Select all rows on this page' }),
			...headers.map((name) => getByRole('button', { name })),
			rowCheckbox(getByRole, 'Airtable API'),
		]);

		getByRole('button', { name: 'Name' }).focus();
		await userEvent.tab();
		expect(getByRole('button', { name: 'Access' })).toHaveFocus();

		await userEvent.keyboard('{Enter}');
		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'Airtable API',
				'Notion API',
				'Bitly API',
			]),
		);
		expect(getByRole('columnheader', { name: 'Access' })).toHaveAttribute('aria-sort', 'ascending');

		await userEvent.keyboard(' ');
		await waitFor(() =>
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'Bitly API',
				'Airtable API',
				'Notion API',
			]),
		);
		expect(getByRole('columnheader', { name: 'Access' })).toHaveAttribute(
			'aria-sort',
			'descending',
		);
	});

	describe('usage sort', () => {
		const usage = (workflows: number) => ({ uses: 0, workflows, activeWorkflows: 0, projects: 0 });
		const USAGE_ROWS = [
			row('bitlyApi', 'Bitly API', 'allow', false, usage(2)),
			row('notionApi', 'Notion API', 'allow', false, usage(5)),
			row('airtableApi', 'Airtable API', 'allow', false),
			row('zoomApi', 'Zoom API', 'allow', false, usage(2)),
			row('boxApi', 'Box API', 'allow', false),
			row('asanaApi', 'Asana API', 'allow', false, usage(2)),
		];

		const clickWorkflows = async (getByRole: (role: string, options?: object) => HTMLElement) =>
			await userEvent.click(getByRole('button', { name: 'Workflows' }));

		it('sorts the counts from low to high, with names A to Z for equal counts and unknown usage last', async () => {
			const { getByTestId, getByRole } = setup(USAGE_ROWS);

			await clickWorkflows(getByRole);

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
					'Asana API',
					'Bitly API',
					'Zoom API',
					'Notion API',
					'Airtable API',
					'Box API',
				]),
			);
		});

		it('sorts from low to high on the first click when the first row has a count', async () => {
			const { getByTestId, getByRole } = setup([
				row('asanaApi', 'Asana API', 'allow', false, usage(5)),
				row('bitlyApi', 'Bitly API', 'allow', false, usage(2)),
			]);

			await clickWorkflows(getByRole);

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['Bitly API', 'Asana API']),
			);
		});

		it('sorts the counts from high to low, with names A to Z for equal counts and unknown usage last', async () => {
			const { getByTestId, getByRole } = setup(USAGE_ROWS);

			await clickWorkflows(getByRole);
			await clickWorkflows(getByRole);

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
					'Notion API',
					'Asana API',
					'Bitly API',
					'Zoom API',
					'Airtable API',
					'Box API',
				]),
			);
		});
	});

	it('does not emit a change when the admin picks the current access', async () => {
		const { getByTestId, emitted } = setup();

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed'));

		expect(emitted('change')).toBeUndefined();
	});

	it('emits the current access of a row whose restriction waits for its review', async () => {
		const { getByTestId, emitted } = setup([
			{ ...row('airtableApi', 'Airtable API'), checking: true },
		]);

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed'));

		expect(emitted('change')).toEqual([['airtableApi', 'allow', 'Airtable API']]);
	});

	it('shows the usage of each row, and no value for an unknown usage', () => {
		const { getByRole, getByTestId, queryByRole } = setup([
			row('bitlyApi', 'Bitly API', 'allow', true, {
				uses: 3,
				workflows: 2,
				activeWorkflows: 1,
				projects: 1,
			}),
			row('notionApi', 'Notion API'),
		]);

		for (const title of ['Uses', 'Workflows', 'Active workflows']) {
			expect(getByRole('columnheader', { name: title })).toBeInTheDocument();
		}
		// The project count of the usage gave way to the Projects column of project policies.
		expect(queryByRole('columnheader', { name: 'Projects' })).not.toBeInTheDocument();
		const usageCells = within(getByTestId('instance-policy-table'))
			.getAllByRole('row')
			.slice(1)
			.map((tableRow) =>
				within(tableRow)
					.getAllByRole('cell')
					.slice(3)
					.map((cell) => cell.textContent?.trim()),
			);
		expect(usageCells).toEqual([
			['3', '2', '1'],
			['—', '—', '—'],
		]);
	});

	describe('Projects column', () => {
		const MARKETING = { projectId: 'marketing', name: 'Marketing', icon: null };
		const SALES = { projectId: 'sales', name: 'Sales', icon: null };

		const withProjects = (
			name: string,
			displayName: string,
			restrictedBy: TypeAccessTableRow['restrictedBy'],
			access: TypeAccessTableRow['access'] = 'allow',
		) => ({ ...row(name, displayName, access), restrictedBy });

		const PROJECT_ROWS = [
			withProjects('anthropicApi', 'Anthropic', [FINANCE]),
			withProjects('notionApi', 'Notion API', [FINANCE, SALES]),
			withProjects('slackApi', 'Slack API', [FINANCE, MARKETING, SALES]),
			withProjects('zoomApi', 'Zoom API', []),
			withProjects('asanaApi', 'Asana API', null),
		];

		const columnTitles = (getByTestId: (id: string) => HTMLElement) =>
			within(getByTestId('instance-policy-table'))
				.getAllByRole('columnheader')
				// The sorted column shows an arrow after its title.
				.map((header) => header.textContent?.replace(/[↑↓]/g, '').trim());

		it('shows the projects that restrict each type after the Access column', () => {
			const { getByTestId } = setup(PROJECT_ROWS, {
				showProjectPolicies: true,
				projectCount: 3,
			});

			expect(columnTitles(getByTestId)).toEqual([
				'',
				'Name',
				'Access',
				'Projects',
				'Uses',
				'Workflows',
				'Active workflows',
			]);
			expect(getByTestId('instance-policy-projects-anthropicApi')).toHaveTextContent(
				'Restricted in Finance Automation',
			);
			expect(getByTestId('instance-policy-projects-notionApi')).toHaveTextContent(
				'Restricted in 2 projects',
			);
			expect(getByTestId('instance-policy-projects-slackApi')).toHaveTextContent(
				'Restricted in all 3 projects',
			);
		});

		it('shows no value for a type that no project restricts, or whose lists are not known', () => {
			const { getByTestId } = setup(PROJECT_ROWS, {
				showProjectPolicies: true,
				projectCount: 3,
			});

			for (const name of ['zoomApi', 'asanaApi']) {
				const cell = getByTestId(`instance-policy-projects-${name}`);
				expect(cell).toHaveTextContent('—');
				expect(cell.tagName).not.toBe('BUTTON');
			}
		});

		it('shows no value for a type that the instance restricts in every project', () => {
			const { getByTestId } = setup([withProjects('bitlyApi', 'Bitly API', [FINANCE], 'deny')], {
				showProjectPolicies: true,
				projectCount: 3,
			});

			const cell = getByTestId('instance-policy-projects-bitlyApi');
			expect(cell).toHaveTextContent('—');
			expect(cell.tagName).not.toBe('BUTTON');
		});

		it('mutes the name of a restricted type and of a type that projects decide', () => {
			const { getByTestId } = setup(
				[
					withProjects('slackApi', 'Slack API', [FINANCE]),
					withProjects('bitlyApi', 'Bitly API', [FINANCE], 'deny'),
					withProjects('ftp', 'FTP', [FINANCE, SALES], 'delegate'),
				],
				{ showProjectPolicies: true, projectCount: 3 },
			);

			expect(getByTestId('instance-policy-name-slackApi')).toHaveClass('text-dark');
			expect(getByTestId('instance-policy-name-bitlyApi')).toHaveClass('text-light');
			expect(getByTestId('instance-policy-name-ftp')).toHaveClass('text-light');
			// Projects decide the type, so the projects that restrict it still show.
			expect(getByTestId('instance-policy-projects-ftp')).toHaveTextContent(
				'Restricted in 2 projects',
			);
		});

		it('says when every project opts in to a type open to project opt-in', async () => {
			const { getByRole, emitted } = setup(
				[withProjects('airtableApi', 'Airtable API', [], 'delegate')],
				{ showProjectPolicies: true, projectCount: 3 },
			);

			await userEvent.click(
				getByRole('button', { name: 'Airtable API: Not restricted in any project. Show projects' }),
			);

			expect(emitted('openProjects')).toEqual([['airtableApi', 'Airtable API']]);
		});

		it('shows no value for a type open to project opt-in when there is no team project', () => {
			const { getByTestId } = setup([withProjects('airtableApi', 'Airtable API', [], 'delegate')], {
				showProjectPolicies: true,
				projectCount: 0,
			});

			const cell = getByTestId('instance-policy-projects-airtableApi');
			expect(cell).toHaveTextContent('—');
			expect(cell.tagName).not.toBe('BUTTON');
		});

		it('has no Projects column unless asked', () => {
			const { getByTestId, queryByTestId } = setup(PROJECT_ROWS, { projectCount: 3 });

			expect(columnTitles(getByTestId)).not.toContain('Projects');
			expect(queryByTestId('instance-policy-projects-anthropicApi')).not.toBeInTheDocument();
		});

		it('asks for the projects of a type on a click, and does not open the row', async () => {
			const { getByRole, emitted } = setup(PROJECT_ROWS, {
				showProjectPolicies: true,
				projectCount: 3,
			});

			const trigger = getByRole('button', {
				name: 'Anthropic: Restricted in Finance Automation. Show projects',
			});
			expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
			await userEvent.click(trigger);

			expect(emitted('openProjects')).toEqual([['anthropicApi', 'Anthropic']]);
			expect(emitted('open')).toBeUndefined();
		});
	});

	it('names each Access dropdown after its row', () => {
		const { getByTestId } = setup();

		expect(accessTrigger(getByTestId, 'bitlyApi')).toHaveAccessibleName('Access of Bitly API');
		expect(accessTrigger(getByTestId, 'bitlyApi')).toHaveTextContent('Restricted');
	});

	it('emits the new access of a row', async () => {
		const { getByTestId, emitted } = setup();

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted'));

		expect(emitted('change')).toEqual([['airtableApi', 'deny', 'Airtable API']]);
	});

	it('offers Allowed, Projects decide and Restricted on the instance, each with its help line', async () => {
		const { getByTestId } = setup();

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));

		await findPopupItem(MENU_ITEM, 'Projects decide');
		expect(popupLabels(MENU_ITEM)).toEqual(['Allowed', 'Projects decide', 'Restricted']);
		expect(
			[...document.querySelectorAll(MENU_ITEM)].map((item) => item.textContent?.trim()),
		).toEqual([
			'AllowedProjects can restrict it',
			'Projects decideRestricted until a project allows it',
			"RestrictedProjects can't allow it",
		]);
	});

	it('emits Projects decide for a row', async () => {
		const { getByTestId, emitted } = setup();

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Projects decide'));

		expect(emitted('change')).toEqual([['airtableApi', 'delegate', 'Airtable API']]);
	});

	it('emits open for a click on a row, but not for a click on its Access menu', async () => {
		const { getByTestId, getByText, emitted } = setup();

		await userEvent.click(getByText('Notion API'));
		expect(emitted('open')).toEqual([['notionApi']]);

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		expect(emitted('open')).toEqual([['notionApi']]);
	});

	it('counts the rows that projects decide on in the filter', async () => {
		const { getByRole } = setup([...ROWS, row('slackApi', 'Slack API', 'delegate')]);

		await openFilter(getByRole);

		expect(await findPopupItem(MENU_ITEM, 'Projects decide (1)')).toBeInTheDocument();
	});

	it('goes back to the first page when the search changes', async () => {
		const rows = paginationRows(26);
		const { getByTestId, getByPlaceholderText } = setup(rows);
		const table = getByTestId('instance-policy-table');

		await fireEvent.click(getByTestId('pagination-next'));
		expect(rowNames(table)).toEqual(['Type 25']);

		// Match all rows so page clamping cannot reset the page.
		await fireEvent.update(getByPlaceholderText('Search credentials'), 'Type');

		expect(rowNames(table)).toEqual(rows.slice(0, 25).map(({ displayName }) => displayName));
	});

	it('shows the chosen number of rows from the Page size control', async () => {
		const { getByTestId } = setup(paginationRows(30));
		const table = getByTestId('instance-policy-table');
		const pagination = within(getByTestId('pagination'));
		expect(rowNames(table)).toHaveLength(25);

		await userEvent.click(pagination.getByRole('combobox', { name: 'Page size' }));
		await userEvent.click(await findPopupItem(OPTION, '10/page'));

		expect(rowNames(table)).toHaveLength(10);
	});

	it('moves to the last page when its rows leave the filter', async () => {
		const rows = paginationRows(26);
		const { getByTestId, rerender } = setup(rows);
		const table = getByTestId('instance-policy-table');

		await fireEvent.click(getByTestId('pagination-next'));
		expect(rowNames(table)).toEqual(['Type 25']);

		const remainingRows = rows.slice(0, 25);
		await rerender({ rows: remainingRows });

		expect(rowNames(table)).toEqual(remainingRows.map(({ displayName }) => displayName));
	});

	it('shows a read-only row without a menu', () => {
		const { getByTestId } = setup([row('slackApi', 'Slack API', 'deny', false)]);

		const cell = getByTestId('instance-policy-access-slackApi');
		expect(cell).toHaveTextContent('Restricted');
		expect(within(cell).queryByRole('button')).not.toBeInTheDocument();
	});

	it('asks for the details of a row when the admin clicks the row', async () => {
		const { getByTestId, emitted } = setup();
		const airtableRow = rowOf(getByTestId, 'Airtable API');

		// A usage cell, which has no control of its own.
		await userEvent.click(airtableRow.querySelectorAll('td')[3]);

		expect(emitted('open')).toEqual([['airtableApi']]);
	});

	it('asks for the details of a row from the keyboard, with its name', async () => {
		const { getByTestId, emitted } = setup();

		getByTestId('instance-policy-open-airtableApi').focus();
		await userEvent.keyboard('{Enter}');

		expect(emitted('open')).toEqual([['airtableApi']]);
	});

	it('does not ask for the details when the admin changes the access', async () => {
		const { getByTestId, emitted } = setup();

		await userEvent.click(accessTrigger(getByTestId, 'airtableApi'));
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted'));

		expect(emitted('change')).toEqual([['airtableApi', 'deny', 'Airtable API']]);
		expect(emitted('open')).toBeUndefined();
	});

	describe('focus when the rows change', () => {
		it('moves the focus to the access filter when the focused row leaves the filter', async () => {
			const { getByTestId, queryByTestId, getByRole, rerender } = setup();
			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted (1)'));
			getByTestId('instance-policy-open-bitlyApi').focus();

			await rerender({ rows: [row('bitlyApi', 'Bitly API', 'allow'), ...ROWS.slice(1)] });

			expect(queryByTestId('instance-policy-open-bitlyApi')).not.toBeInTheDocument();
			await waitFor(() => expect(accessFilter(getByRole)).toHaveFocus());
		});

		it('keeps the focus on the search box while the search changes the rows', async () => {
			const { getByTestId, getByPlaceholderText } = setup();
			const searchBox = getByPlaceholderText('Search credentials');

			await userEvent.type(searchBox, 'notion');

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['Notion API']),
			);
			expect(searchBox).toHaveFocus();
		});

		it('keeps the focus on a row that stays in the table', async () => {
			const { getByTestId, rerender } = setup();
			const airtableButton = getByTestId('instance-policy-open-airtableApi');
			airtableButton.focus();

			await rerender({ rows: ROWS.filter(({ name }) => name !== 'bitlyApi') });

			expect(airtableButton).toHaveFocus();
		});

		it('keeps the focus on a row that moves when the table is sorted by access', async () => {
			const rows = [...ROWS, row('zoomApi', 'Zoom API')];
			const { getByTestId, getByRole, rerender } = setup(rows);
			await userEvent.click(getByRole('button', { name: 'Access' }));
			getByTestId('instance-policy-open-airtableApi').focus();

			await rerender({
				rows: rows.map((item) =>
					item.name === 'airtableApi' ? { ...item, access: 'deny' } : item,
				),
			});

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
					'Notion API',
					'Zoom API',
					'Airtable API',
					'Bitly API',
				]),
			);
			expect(getByTestId('instance-policy-open-airtableApi')).toHaveFocus();
		});

		it('does not move the focus of a control that is not a row', async () => {
			const { getByTestId, rerender } = setup(paginationRows(30));
			getByTestId('pagination-next').focus();

			// With ten rows or fewer, the table shows no pagination.
			await rerender({ rows: paginationRows(5) });

			expect(document.activeElement).toBe(document.body);
		});

		it('does not move a focus that is outside the table', async () => {
			const { rerender } = setup();
			const outside = document.createElement('button');
			document.body.appendChild(outside);
			try {
				outside.focus();

				await rerender({ rows: [] });

				expect(outside).toHaveFocus();
			} finally {
				outside.remove();
			}
		});
	});

	it('asks for the details of a read-only row when the admin clicks its access', async () => {
		const { getByTestId, emitted } = setup([row('slackApi', 'Slack API', 'delegate', false)]);

		await userEvent.click(getByTestId('instance-policy-access-slackApi'));

		expect(emitted('open')).toEqual([['slackApi']]);
	});

	describe('no match', () => {
		const noMatch = (queryByTestId: (id: string) => HTMLElement | null) =>
			queryByTestId('instance-policy-no-match');

		it('does not show the message when rows match', () => {
			const { queryByTestId } = setup();

			expect(noMatch(queryByTestId)).not.toBeInTheDocument();
		});

		it('shows the message when the search matches no row', async () => {
			const { getByPlaceholderText, getByTestId } = setup();

			await fireEvent.update(getByPlaceholderText('Search credentials'), 'zzz');

			expect(getByTestId('instance-policy-no-match')).toHaveTextContent(
				'No credentials match your search or filter',
			);
		});

		it('names the node types in the search and in the message on the Nodes tab', async () => {
			const { getByPlaceholderText, getByTestId } = setup(ROWS, { kind: 'node' });

			await fireEvent.update(getByPlaceholderText('Search nodes'), 'zzz');

			expect(getByTestId('instance-policy-no-match')).toHaveTextContent(
				'No nodes match your search or filter',
			);
		});

		it('shows the message when an access change takes the last row out of the filter', async () => {
			const { getByRole, getByTestId, rerender } = setup();
			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted (1)'));

			await rerender({ rows: ROWS.map((typeRow) => ({ ...typeRow, access: 'allow' })) });

			expect(getByTestId('instance-policy-no-match')).toBeInTheDocument();
		});

		it('does not show the message during the first load', async () => {
			const { getByPlaceholderText, queryByTestId, rerender } = setup([]);
			await rerender({ loading: true });
			await fireEvent.update(getByPlaceholderText('Search credentials'), 'zzz');

			expect(noMatch(queryByTestId)).not.toBeInTheDocument();
		});

		it('keeps the message, with no skeleton rows, while the access reloads after a save', async () => {
			const { getByPlaceholderText, getByTestId, rerender } = setup();
			await fireEvent.update(getByPlaceholderText('Search credentials'), 'zzz');

			await rerender({ loading: true });

			expect(getByTestId('instance-policy-no-match')).toBeInTheDocument();
			expect(getByTestId('instance-policy-table').querySelector('.el-skeleton')).toBeNull();
		});

		it('clears the search and the filter, and puts the focus on the search box', async () => {
			const { getByPlaceholderText, getByRole, getByTestId, queryByTestId } = setup();
			const searchBox = getByPlaceholderText('Search credentials');
			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted (1)'));
			await fireEvent.update(searchBox, 'Notion');

			getByRole('button', { name: 'Clear search and filter' }).focus();
			await userEvent.keyboard('{Enter}');

			expect(noMatch(queryByTestId)).not.toBeInTheDocument();
			expect(searchBox).toHaveValue('');
			expect(accessFilter(getByRole)).toHaveTextContent('All (3)');
			expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
				'Airtable API',
				'Bitly API',
				'Notion API',
			]);
			expect(searchBox).toHaveFocus();
		});
	});

	describe('selection', () => {
		it('gives each row a checkbox named after it, and disables it on a read-only row', () => {
			const { getByRole } = setup([...ROWS, row('slackApi', 'Slack API', 'delegate', false)]);

			expect(rowCheckbox(getByRole, 'Bitly API')).toBeEnabled();
			expect(rowCheckbox(getByRole, 'Slack API')).toBeDisabled();
			expect(getByRole('checkbox', { name: 'Select all rows on this page' })).toBeInTheDocument();
		});

		it('shows the bar with the count and the actions, and announces the count', async () => {
			const { getByRole, getByTestId, queryByTestId } = setup();
			expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();

			for (const name of ['Bitly API', 'Airtable API', 'Notion API']) {
				await userEvent.click(rowCheckbox(getByRole, name));
			}

			const bar = within(getByTestId('selected-items-info'));
			expect(bar.getByText('3 rows selected')).toBeInTheDocument();
			expect(bar.getByRole('button', { name: 'Restrict' })).toBeEnabled();
			expect(bar.getByRole('button', { name: 'Allow' })).toBeEnabled();
			expect(bar.getByRole('button', { name: 'Clear selection' })).toBeInTheDocument();
			expect(getByTestId('policy-bulk-status')).toHaveTextContent('3 rows selected');
		});

		it('does not open a row when the admin clicks its checkbox', async () => {
			const { getByRole, emitted } = setup();

			await userEvent.click(rowCheckbox(getByRole, 'Airtable API'));

			expect(emitted('open')).toBeUndefined();
		});

		it('emits the selected types with the access of the action', async () => {
			const { getByRole, getByTestId, emitted } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));
			await userEvent.click(rowCheckbox(getByRole, 'Airtable API'));

			await userEvent.click(getByTestId('policy-bulk-allow'));
			await userEvent.click(getByTestId('policy-bulk-restrict'));

			const types = [
				{ name: 'bitlyApi', label: 'Bitly API' },
				{ name: 'airtableApi', label: 'Airtable API' },
			];
			expect(emitted('bulkChange')).toEqual([
				[types, 'allow'],
				[types, 'deny'],
			]);
		});

		it('lets projects decide on the selected types, only on a page that can set it', async () => {
			const { getByRole, getByTestId, emitted } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Airtable API'));

			await userEvent.click(getByTestId('policy-bulk-delegate'));

			expect(emitted('bulkChange')).toEqual([
				[[{ name: 'airtableApi', label: 'Airtable API' }], 'delegate'],
			]);
		});

		it('has no Let projects decide action for rows that cannot have it', async () => {
			const projectRows = ROWS.map((r) => ({ ...r, options: PROJECT_ACCESS_OPTIONS }));
			const { getByRole, queryByTestId } = setup(projectRows);

			await userEvent.click(rowCheckbox(getByRole, 'Airtable API'));

			expect(queryByTestId('policy-bulk-delegate')).not.toBeInTheDocument();
		});

		it('disables the action that would change no selected row', async () => {
			const { getByRole, getByTestId } = setup();

			await userEvent.click(rowCheckbox(getByRole, 'Airtable API'));

			expect(getByTestId('policy-bulk-allow')).toHaveAttribute('aria-disabled', 'true');
			expect(getByTestId('policy-bulk-restrict')).not.toHaveAttribute('aria-disabled');
		});

		it('keeps the selection when the page, the search or the filter changes', async () => {
			const { getByRole, getByTestId, getByPlaceholderText } = setup(TWO_PAGES);

			await userEvent.click(rowCheckbox(getByRole, 'Type 00'));
			await fireEvent.click(getByTestId('pagination-next'));
			await userEvent.click(rowCheckbox(getByRole, 'Type 25'));
			await fireEvent.update(getByPlaceholderText('Search credentials'), 'Type 25');
			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed (1)'));

			expect(within(getByTestId('selected-items-info')).getByText('2 rows selected')).toBeVisible();
			expect(rowCheckbox(getByRole, 'Type 25')).toHaveAttribute('aria-checked', 'true');
		});

		it('selects the rows of the page from the page checkbox, and keeps the rows of other pages', async () => {
			const { getByRole, getByTestId } = setup(TWO_PAGES);
			const selectAll = () => pageCheckbox(getByRole);
			const bar = () => within(getByTestId('selected-items-info'));

			await userEvent.click(selectAll());
			// The 25 rows of the first page, without the read-only row.
			expect(bar().getByText('24 rows selected')).toBeInTheDocument();
			expect(selectAll()).toHaveAttribute('aria-checked', 'true');

			await fireEvent.click(getByTestId('pagination-next'));
			expect(selectAll()).toHaveAttribute('aria-checked', 'false');
			await userEvent.click(selectAll());
			expect(bar().getByText('31 rows selected')).toBeInTheDocument();

			// Clearing the second page keeps the rows of the first page.
			await userEvent.click(selectAll());
			expect(bar().getByText('24 rows selected')).toBeInTheDocument();
		});

		it('selects only the rows that the filter shows', async () => {
			const { getByRole, getByTestId, emitted } = setup();

			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted (1)'));
			await userEvent.click(getByRole('checkbox', { name: 'Select all rows on this page' }));
			expect(within(getByTestId('selected-items-info')).getByText('1 row selected')).toBeVisible();

			await userEvent.click(getByTestId('policy-bulk-allow'));
			expect(emitted('bulkChange')).toEqual([
				[[{ name: 'bitlyApi', label: 'Bitly API' }], 'allow'],
			]);
		});

		describe('select all rows on every page', () => {
			it('offers to select the rows that the admin can change on every page, then to clear them', async () => {
				const { getByRole, getByTestId, queryByTestId } = setup(TWO_PAGES);
				expect(queryByTestId('data-table-select-all')).not.toBeInTheDocument();

				await userEvent.click(pageCheckbox(getByRole));
				// The 25 rows of the first page, without the read-only row.
				expect(getByTestId('data-table-select-all')).toHaveTextContent(
					'All 24 credentials on this page are selected.',
				);

				const action = getByRole('button', { name: 'Select all 31 credentials' });
				expect(action).toHaveAttribute('data-attr', 'instance-policy-select-all');
				await userEvent.click(action);

				expect(
					within(getByTestId('selected-items-info')).getByText('31 rows selected'),
				).toBeVisible();
				expect(getByTestId('data-table-select-all')).toHaveTextContent(
					'All 31 credentials are selected.',
				);
				// The same button now clears the selection, so the focus stays on it.
				expect(action).toHaveTextContent('Clear selection');
				expect(action).toHaveFocus();
			});

			it('selects only the rows that the search and the filter show, and keeps the others', async () => {
				const { getByRole, getByTestId, getByPlaceholderText, emitted } = setup([
					...TWO_PAGES,
					row('other', 'Other API'),
				]);

				// The search hides Other API, and the filter hides Restricted type.
				await userEvent.click(rowCheckbox(getByRole, 'Other API'));
				await userEvent.click(rowCheckbox(getByRole, 'Restricted type'));
				await fireEvent.update(getByPlaceholderText('Search credentials'), 'type');
				await openFilter(getByRole);
				await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed (30)'));
				await userEvent.click(pageCheckbox(getByRole));
				await userEvent.click(getByRole('button', { name: 'Select all 30 credentials' }));

				expect(
					within(getByTestId('selected-items-info')).getByText('32 rows selected'),
				).toBeVisible();
				await userEvent.click(getByTestId('policy-bulk-allow'));
				const [[types]] = emitted<[Array<{ name: string }>]>('bulkChange');
				expect(types).toHaveLength(32);
				expect(types.slice(0, 2)).toEqual([
					{ name: 'other', label: 'Other API' },
					{ name: 'restricted', label: 'Restricted type' },
				]);
			});

			it('does not say that all rows are selected when a selected row is hidden', async () => {
				const { getByRole, getByTestId } = setup(TWO_PAGES);

				// One hidden row and 29 of the 30 shown rows: as many as the filter shows, but not all.
				await userEvent.click(rowCheckbox(getByRole, 'Restricted type'));
				await openFilter(getByRole);
				await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed (30)'));
				await userEvent.click(pageCheckbox(getByRole));
				await fireEvent.click(getByTestId('pagination-next'));
				for (const name of ['Type 25', 'Type 26', 'Type 27', 'Type 28']) {
					await userEvent.click(rowCheckbox(getByRole, name));
				}
				await fireEvent.click(getByTestId('pagination-prev'));

				expect(getByTestId('data-table-select-all')).toHaveTextContent(
					'All 25 credentials on this page are selected.',
				);
				expect(getByRole('button', { name: 'Select all 30 credentials' })).toBeInTheDocument();
			});

			it('names the node types on the Nodes tab', async () => {
				const { getByRole, getByTestId } = setup(TWO_PAGES, { kind: 'node' });

				await userEvent.click(pageCheckbox(getByRole));

				expect(getByTestId('data-table-select-all')).toHaveTextContent(
					'All 24 nodes on this page are selected.',
				);
			});

			it('disables the page checkbox when no row can change', () => {
				const { getByRole } = setup([row('readOnly', 'Read only', 'delegate', false)]);

				expect(getByRole('checkbox', { name: 'Select all rows on this page' })).toBeDisabled();
			});
		});

		it('clears the selection and moves the focus to the select-all checkbox', async () => {
			const { getByRole, getByTestId, queryByTestId } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));

			await userEvent.click(getByRole('button', { name: 'Clear selection' }));

			expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();
			expect(rowCheckbox(getByRole, 'Bitly API')).toHaveAttribute('aria-checked', 'false');
			expect(getByTestId('policy-bulk-status')).toHaveTextContent('Selection cleared');
			await waitFor(() =>
				expect(getByRole('checkbox', { name: 'Select all rows on this page' })).toHaveFocus(),
			);
		});

		it('keeps the focus on the action while it runs, then moves it to the select-all checkbox', async () => {
			const { getByRole, getByTestId, rerender } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));
			const allow = getByTestId('policy-bulk-allow');
			allow.focus();

			await userEvent.keyboard('{Enter}');
			await rerender({ bulkBusy: true });
			// A native `disabled` would move the focus to the body in a browser.
			expect(allow).not.toHaveAttribute('disabled');
			expect(allow).toHaveAttribute('aria-disabled', 'true');
			expect(allow).toHaveFocus();

			await rerender({ bulkBusy: false, selection: [] });
			await waitFor(() =>
				expect(getByRole('checkbox', { name: 'Select all rows on this page' })).toHaveFocus(),
			);
		});

		it('moves the focus to the access filter when no row on the page can change after the action', async () => {
			const { getByRole, getByTestId, rerender } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));
			getByTestId('policy-bulk-allow').focus();

			await rerender({
				rows: ROWS.map((r) => ({ ...r, editable: false })),
				selection: [],
			});

			expect(getByRole('checkbox', { name: 'Select all rows on this page' })).toBeDisabled();
			await waitFor(() => expect(accessFilter(getByRole)).toHaveFocus());
		});

		it('clears the selection when the admin presses Escape in the bar', async () => {
			const { getByRole, getByTestId, queryByTestId } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));

			getByTestId('policy-bulk-allow').focus();
			await userEvent.keyboard('{Escape}');

			expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();
		});

		it('drops a selected type that becomes read-only', async () => {
			const { getByRole, getByTestId, queryByTestId, rerender } = setup();
			await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));
			expect(getByTestId('selected-items-info')).toBeInTheDocument();

			await rerender({ rows: [row('bitlyApi', 'Bitly API', 'delegate', false), ...ROWS.slice(1)] });

			expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();
		});
	});

	describe('Set by', () => {
		const SET_BY_ROWS = [
			{ ...row('airtableApi', 'Airtable API'), setBy: 'instance' as const },
			{ ...row('bitlyApi', 'Bitly API', 'deny'), setBy: 'project' as const },
			{ ...row('notionApi', 'Notion API', 'deny', false), setBy: 'lockedByInstance' as const },
		];

		it('has no Set by column or filters by default', async () => {
			const { getByTestId, getByRole, queryByRole } = setup(SET_BY_ROWS);

			expect(queryByRole('columnheader', { name: 'Set by' })).not.toBeInTheDocument();
			await openFilter(getByRole);
			expect(popupLabels(MENU_ITEM)).toEqual([
				'All (3)',
				'Allowed (1)',
				'Projects decide (0)',
				'Restricted (2)',
			]);
			expect(getByTestId('instance-policy-table')).not.toHaveTextContent('This project');
		});

		it('shows who sets each row when showSetBy is on', () => {
			const { getByTestId, getByRole } = setup(SET_BY_ROWS, { showSetBy: true });

			expect(getByRole('columnheader', { name: 'Set by' })).toBeInTheDocument();
			expect(
				within(getByTestId('instance-policy-table'))
					.getAllByRole('row')
					.slice(1)
					.map((tableRow) => within(tableRow).getAllByRole('cell')[3]?.textContent?.trim()),
			).toEqual(['Instance', 'This project', 'Locked by instance']);
		});

		it('adds the two filters by who sets the access, with their count, also at zero', async () => {
			const { getByRole } = setup([SET_BY_ROWS[0]], { showSetBy: true });

			await openFilter(getByRole);

			expect(popupLabels(MENU_ITEM)).toEqual([
				'All (1)',
				'Allowed (1)',
				'Restricted (0)',
				'Restricted by default (0)',
				'Set by this project (0)',
				'Locked by instance (0)',
			]);
		});

		it.each([
			['Set by this project (1)', 'Bitly API'],
			['Locked by instance (1)', 'Notion API'],
		])('shows only the rows of the filter %s', async (label, name) => {
			const { getByTestId, getByRole } = setup(SET_BY_ROWS, { showSetBy: true });

			await openFilter(getByRole);
			await userEvent.click(await findPopupItem(MENU_ITEM, label));

			await waitFor(() => expect(rowNames(getByTestId('instance-policy-table'))).toEqual([name]));
		});

		describe('a type that the instance leaves to projects', () => {
			const OPT_IN_ROWS = [
				{
					...row('airtableApi', 'Airtable API', 'allow'),
					options: PROJECT_ACCESS_OPTIONS,
					setBy: 'instance' as const,
				},
				{
					...row('notionApi', 'Notion API', 'deny'),
					options: OPT_IN_ACCESS_OPTIONS,
					setBy: 'instance' as const,
				},
				{
					...row('slackApi', 'Slack API', 'allow'),
					options: OPT_IN_ACCESS_OPTIONS,
					setBy: 'project' as const,
				},
			];

			it('shows Restricted by default and offers Allowed or Restricted by default', async () => {
				const { getByTestId } = setup(OPT_IN_ROWS, { showSetBy: true });

				expect(accessTrigger(getByTestId, 'notionApi')).toHaveTextContent('Restricted by default');
				await userEvent.click(accessTrigger(getByTestId, 'slackApi'));

				await findPopupItem(MENU_ITEM, 'Restricted by default');
				expect(popupLabels(MENU_ITEM)).toEqual(['Allowed', 'Restricted by default']);
			});

			it('counts it under Restricted by default only', async () => {
				const { getByTestId, getByRole } = setup(OPT_IN_ROWS, { showSetBy: true });

				await openFilter(getByRole);
				expect(popupLabels(MENU_ITEM)).toEqual([
					'All (3)',
					'Allowed (2)',
					'Restricted (0)',
					'Restricted by default (1)',
					'Set by this project (1)',
					'Locked by instance (0)',
				]);

				await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted by default (1)'));
				await waitFor(() =>
					expect(rowNames(getByTestId('instance-policy-table'))).toEqual(['Notion API']),
				);
			});
		});

		it('counts the filters by the rows that the search keeps', async () => {
			const { getByRole, getByPlaceholderText } = setup(SET_BY_ROWS, { showSetBy: true });

			await userEvent.type(getByPlaceholderText('Search credentials'), 'notion');
			await openFilter(getByRole);

			await waitFor(() =>
				expect(popupLabels(MENU_ITEM)).toEqual([
					'All (1)',
					'Allowed (0)',
					'Restricted (1)',
					'Restricted by default (0)',
					'Set by this project (0)',
					'Locked by instance (1)',
				]),
			);
		});

		it('sorts the rows by who sets them', async () => {
			const { getByTestId, getByRole } = setup(SET_BY_ROWS, { showSetBy: true });

			await userEvent.click(getByRole('button', { name: 'Set by' }));

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
					'Airtable API',
					'Bitly API',
					'Notion API',
				]),
			);

			await userEvent.click(getByRole('button', { name: 'Set by' }));

			await waitFor(() =>
				expect(rowNames(getByTestId('instance-policy-table'))).toEqual([
					'Notion API',
					'Bitly API',
					'Airtable API',
				]),
			);
		});
	});

	describe('switching parts off', () => {
		it('shows no checkboxes, select-all button or selection bar when it is not selectable', () => {
			// A selected name would show the bar, so the bar must be hidden by the prop.
			const { queryByRole, queryByTestId } = setup(ROWS, {
				selectable: false,
				selection: ['bitlyApi'],
			});

			expect(queryByRole('checkbox')).not.toBeInTheDocument();
			expect(queryByTestId('data-table-select-all')).not.toBeInTheDocument();
			expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();
		});

		it('shows no usage columns when usageColumns is empty', () => {
			const { getAllByRole, queryByRole } = setup(ROWS, { usageColumns: [] });

			// The select column, Name and Access.
			expect(getAllByRole('columnheader')).toHaveLength(3);
			for (const title of ['Projects', 'Uses', 'Workflows', 'Active workflows']) {
				expect(queryByRole('columnheader', { name: title })).not.toBeInTheDocument();
			}
		});

		it('shows only the usage columns that it is given', () => {
			const { getByRole, queryByRole } = setup(ROWS, {
				usageColumns: ['uses', 'workflows', 'activeWorkflows'],
			});

			expect(queryByRole('columnheader', { name: 'Projects' })).not.toBeInTheDocument();
			for (const title of ['Uses', 'Workflows', 'Active workflows']) {
				expect(getByRole('columnheader', { name: title })).toBeInTheDocument();
			}
		});
	});
});
