import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';

import {
	archivedWorkflow,
	notOnBranchWorkflow,
	otherProjectCredential,
	outsideAccessWorkflow,
	personalCredential,
	unreachableWorkflow,
	unsharedCredential,
} from '../../__tests__/missingDependencies.fixtures';
import { billingPreview } from '../../__tests__/preview.fixtures';
import {
	crossProjectMoveBlockers,
	indexBlockers,
	indexByWorkflow,
	listDependencyBlockers,
	type Blocker,
} from '../../promotionOperation';
import { buildSelectionGraph, resolveInclusion } from '../../promotionPreview.selection';
import { buildPreviewTree } from '../../promotionPreview.tree';
import PromotionResourceTree from './PromotionResourceTree.vue';

const graph = buildSelectionGraph(billingPreview(), 'promote');
const tree = buildPreviewTree(billingPreview(), { shared: 'shared' });
const renderComponent = createComponentRenderer(PromotionResourceTree);

function render(selectedKeys: string[]) {
	const selected = new Set(selectedKeys);
	return renderComponent({
		pinia: createTestingPinia(),
		props: {
			tree,
			graph,
			selected,
			inclusion: resolveInclusion(graph, selected),
			disabled: new Set(),
			locked: false,
			direction: 'promote',
			blockers: indexBlockers([]),
		},
	});
}

const row = (getAllByTestId: (id: string) => HTMLElement[], key: string) => {
	const match = getAllByTestId('promotion-preview-tree-row').find(
		(element) => element.dataset.resourceKey === key,
	);
	if (!match) throw new Error(`No tree row for ${key}`);
	return within(match);
};

describe('PromotionResourceTree', () => {
	it('should show required dependencies as checked and read-only, and unused ones as unchecked', () => {
		const { getAllByTestId } = render(['workflow:w1']);

		const table = row(getAllByTestId, 'dataTable:t1').getByRole('checkbox');
		expect(table).toBeChecked();
		expect(table).toBeDisabled();
		// "Format currency" is a sub-workflow of the selected workflow. Selecting a caller does not include it.
		expect(row(getAllByTestId, 'workflow:w4').getByRole('checkbox')).not.toBeChecked();
	});

	it('should tag a locked row as required and name the selected workflows that need it', async () => {
		const { getAllByTestId, findByTestId } = render(['workflow:w1', 'workflow:w2']);

		const requiredTag = row(getAllByTestId, 'dataTable:t1').getByTestId(
			'promotion-preview-tree-required',
		);
		expect(requiredTag).toHaveTextContent('(required)');
		// The workflows themselves are selected, not required, so they get no tag.
		expect(
			row(getAllByTestId, 'workflow:w1').queryByTestId('promotion-preview-tree-required'),
		).toBeNull();
		// Unused dependencies are not included, so they get no tag either.
		expect(
			row(getAllByTestId, 'credential:c2').queryByTestId('promotion-preview-tree-required'),
		).toBeNull();

		await userEvent.hover(requiredTag);
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'Required by Invoice reconciliation, Payment reminders',
		);
	});

	it('should say on hover of a disabled checkbox why users cannot change it', async () => {
		const { getAllByTestId, findByTestId, queryByTestId } = render(['workflow:w1', 'workflow:w2']);
		const wrapper = (key: string) =>
			row(getAllByTestId, key).getByTestId('promotion-preview-tree-checkbox-wrapper');

		// A row that users can change has no tooltip.
		await userEvent.hover(wrapper('workflow:w1'));
		expect(queryByTestId('tooltip-content')).toBeNull();

		// A locked row names the selected workflows that need it.
		await userEvent.hover(wrapper('dataTable:t1'));
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'Required by Invoice reconciliation, Payment reminders',
		);
	});

	it('should say on hover that a dependency nothing selected needs goes along with its workflows', async () => {
		const { getAllByTestId, findByTestId } = render([]);

		await userEvent.hover(
			row(getAllByTestId, 'tag:g1').getByTestId('promotion-preview-tree-checkbox-wrapper'),
		);
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'Goes along with the workflows that use it',
		);
	});

	it('should say on hover why users cannot select a sub-workflow of another project', async () => {
		const { getAllByTestId, findByTestId } = render([]);

		const logger = row(getAllByTestId, 'workflow:w9');
		expect(logger.getByRole('checkbox')).toBeDisabled();

		await userEvent.hover(logger.getByText('Shared logger'));
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'This sub-workflow is in another project. Promote it from that project.',
		);
	});

	it('should mark each changed resource with a letter that names the change, and nothing on unchanged ones', () => {
		const { getAllByTestId } = render([]);
		const change = (key: string) => {
			const marker = row(getAllByTestId, key).queryByTestId('promotion-preview-tree-change');
			return marker ? [marker.textContent?.trim(), marker.getAttribute('aria-label')] : undefined;
		};

		expect(change('workflow:w1')).toEqual(['M', 'Modified']);
		expect(change('workflow:w3')).toEqual(['N', 'New']);
		expect(change('folder:f1')).toEqual(['M', 'Renamed']);
		expect(change('workflow:w2')).toBeUndefined();
	});

	it('should show a label with a count above each run of one type when users turn on type labels', async () => {
		const { getByRole, queryAllByTestId } = render([]);
		const labels = () =>
			queryAllByTestId('promotion-preview-tree-type-label').map((label) =>
				label.textContent?.trim(),
			);

		const toggle = getByRole('switch', { name: 'Show types' });

		expect(labels()).toEqual([]);
		expect(toggle).not.toBeChecked();
		await userEvent.click(toggle);

		expect(toggle).toBeChecked();
		expect(labels()).toEqual([
			'Workflows (5)',
			'Credentials (2)',
			'Data tables (1)',
			'Sub-workflows (1)',
			'Variables (1)',
			'Tags (1)',
		]);
	});

	it('should show "…/" in front of the name of a row in a folder, and the full path on hover', async () => {
		const { getAllByTestId, findByTestId } = render([]);
		const path = (key: string) =>
			row(getAllByTestId, key).queryByTestId('promotion-preview-tree-path')?.textContent?.trim();

		expect(path('workflow:w1')).toBe('…/');
		// "Reports" has no change of its own, but the row still shows that it sits in a folder.
		expect(path('workflow:w3')).toBe('…/');
		expect(path('workflow:w4')).toBeUndefined();
		expect(row(getAllByTestId, 'workflow:w1').getByRole('button')).toHaveAttribute(
			'aria-description',
			'Billing / Payments / Invoice reconciliation',
		);

		await userEvent.hover(
			row(getAllByTestId, 'workflow:w1').getByTestId('promotion-preview-tree-path'),
		);
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'Billing / Payments / Invoice reconciliation',
		);
	});

	it('should filter the rows by name and keep the heading of each section with a match', async () => {
		const { getByTestId, getByRole, queryAllByTestId, getAllByTestId } = render([]);
		const keys = () =>
			queryAllByTestId('promotion-preview-tree-row').map((element) => element.dataset.resourceKey);
		const sections = () =>
			queryAllByTestId('promotion-preview-tree-group').map((element) => element.dataset.groupId);

		await userEvent.type(getByRole('textbox', { name: 'Search changes' }), 'PAY');

		expect(keys()).toEqual(['folder:f1', 'workflow:w2']);
		expect(sections()).toEqual(['section:project:p1']);
		// The heading still counts every row of the project, not only the matches.
		expect(
			within(getAllByTestId('promotion-preview-tree-group')[0]).getByTestId(
				'promotion-preview-group-total',
			),
		).toHaveTextContent('(8)');

		await userEvent.clear(getByRole('textbox', { name: 'Search changes' }));
		await userEvent.type(getByRole('textbox', { name: 'Search changes' }), 'zzz');
		expect(keys()).toEqual([]);
		expect(getByTestId('promotion-preview-tree-no-match')).toHaveTextContent(
			'No changes match your search',
		);
	});

	it('should count the resources that "Select all" can select', () => {
		const { getByTestId } = render([]);

		// The four workflows. Dependencies come with them and are not selectable here.
		expect(getByTestId('promotion-preview-select-all-total')).toHaveTextContent('(4)');
	});

	it('should mute the name and icon of a disabled row only, whether it is selected or not', () => {
		const { getAllByTestId } = render(['workflow:w1']);

		const labelOf = (key: string) =>
			getAllByTestId('promotion-preview-tree-row')
				.find((element) => element.dataset.resourceKey === key)
				?.querySelector('button:not([role="checkbox"])');

		expect(labelOf('dataTable:t1')?.className).toContain('muted');
		expect(labelOf('workflow:w4')?.className).not.toContain('muted');
		expect(labelOf('workflow:w1')?.className).not.toContain('muted');
	});

	it('should mute the name of a disabled row that is not selected', () => {
		const selected = new Set<string>();
		const { getAllByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: {
				tree,
				graph,
				selected,
				inclusion: resolveInclusion(graph, selected),
				disabled: new Set(['workflow:w3']),
				locked: false,
				direction: 'promote',
				blockers: indexBlockers([]),
			},
		});

		const buttonOf = (key: string) =>
			getAllByTestId('promotion-preview-tree-row')
				.find((element) => element.dataset.resourceKey === key)
				?.querySelector('button:not([role="checkbox"])');

		expect(row(getAllByTestId, 'workflow:w3').getByRole('checkbox')).not.toBeChecked();
		expect(buttonOf('workflow:w3')?.className).toContain('muted');
		expect(buttonOf('workflow:w2')?.className).not.toContain('muted');
	});

	it('should say "a personal project" in a blocker tooltip, because the server leaves out its name', async () => {
		const base = billingPreview();
		const preview = {
			...base,
			resources: base.resources.map((resource) =>
				resource.key === 'workflow:w2'
					? {
							...resource,
							change: 'deleted' as const,
							movedToProject: { id: 'p9' },
						}
					: resource,
			),
		};
		const movedGraph = buildSelectionGraph(preview, 'promote');
		const { getByTestId, findByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: {
				tree: buildPreviewTree(preview, { shared: 'shared' }),
				graph: movedGraph,
				selected: new Set<string>(),
				inclusion: resolveInclusion(movedGraph, new Set()),
				disabled: new Set(),
				locked: false,
				direction: 'promote',
				blockers: indexBlockers(crossProjectMoveBlockers(movedGraph)),
			},
		});

		await userEvent.hover(getByTestId('promotion-preview-tree-blocker'));

		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'moved to a personal project on this instance',
		);
	});

	it('should open the reason of a Promote blocker on keyboard focus', async () => {
		const base = billingPreview();
		const preview = {
			...base,
			resources: base.resources.map((resource) =>
				resource.key === 'workflow:w2'
					? {
							...resource,
							change: 'deleted' as const,
							movedToProject: { id: 'p2', name: 'Ops' },
						}
					: resource,
			),
		};
		const movedGraph = buildSelectionGraph(preview, 'promote');
		const { getByTestId, findByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: {
				tree: buildPreviewTree(preview, { shared: 'shared' }),
				graph: movedGraph,
				selected: new Set<string>(),
				inclusion: resolveInclusion(movedGraph, new Set()),
				disabled: new Set(),
				locked: false,
				direction: 'promote',
				blockers: indexBlockers(crossProjectMoveBlockers(movedGraph)),
			},
		});
		const marker = getByTestId('promotion-preview-tree-blocker');

		// The row of a workflow with an issue has a warning triangle, and no highlight.
		expect(marker.querySelector('[data-icon]')).toHaveAttribute('data-icon', 'triangle-alert');
		expect(marker.closest('li')?.className).not.toMatch(/blocked/);
		expect(marker).toHaveAttribute('tabindex', '0');
		marker.focus();

		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'moved to Ops on this instance',
		);
	});

	describe('dependencies that stop an Apply', () => {
		// "Invoice reconciliation" (w1) uses a credential that the project cannot use.
		const outside = listDependencyBlockers([unsharedCredential]);
		const renderBlocked = (blockerList: Blocker[], missing = [unsharedCredential]) => {
			const blockers = indexBlockers(blockerList);
			const selected = new Set(['workflow:w3']);
			return renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree,
					graph,
					selected,
					inclusion: resolveInclusion(graph, selected),
					disabled: blockers.blocked,
					locked: false,
					direction: 'apply',
					blockers,
					missingDependencies: indexByWorkflow(missing),
				},
			});
		};

		it('should count a dependency that stops a workflow as an issue that needs action', () => {
			const { getAllByTestId } = renderBlocked(outside);

			const workflow = row(getAllByTestId, 'workflow:w1');
			const marker = workflow.getByTestId('promotion-preview-tree-blocker');
			// The Issues tab lists the credential under "Needs your action".
			expect(marker).toHaveAccessibleName('1 issue needs your action.');
			expect(marker.querySelector('[data-icon]')).toHaveAttribute('data-icon', 'triangle-alert');
			// The marker of the issue replaces the muted marker of a missing dependency.
			expect(workflow.queryByTestId('promotion-preview-tree-dependencies')).not.toBeInTheDocument();
			expect(workflow.getByRole('checkbox')).not.toBeChecked();
			expect(workflow.getByRole('checkbox')).toBeDisabled();
			expect(
				row(getAllByTestId, 'credential:c1').getByTestId('promotion-preview-tree-blocker'),
			).toHaveAccessibleName(
				"This credential exists, but 1 workflow that depends on it can't use it. Ask an admin to share it with this project.",
			);
		});

		it('should count each issue that stops a workflow, of both kinds', () => {
			const { getAllByTestId } = renderBlocked([
				...outside,
				{
					kind: 'missing',
					resourceKey: 'variable:global:API_URL',
					workflowKeys: ['workflow:w1'],
				},
			]);

			expect(
				row(getAllByTestId, 'workflow:w1').getByTestId('promotion-preview-tree-blocker'),
			).toHaveAccessibleName('2 issues need your action.');
		});

		// "Invoice reconciliation" (w1) uses each of these dependencies. They do not stop it.
		const usedByBlocked = { consumers: unsharedCredential.consumers };
		const outsideWorkflow = { ...unreachableWorkflow, ...usedByBlocked };
		it.each([
			[
				'one dependency that is outside the access of the user',
				[outsideWorkflow],
				'1 issue needs your action. 1 is outside your access.',
			],
			[
				'two dependencies that are outside the access of the user',
				[outsideWorkflow, { ...outsideWorkflow, id: 'w14', name: 'Close ledger' }],
				'1 issue needs your action. 2 are outside your access.',
			],
			[
				'a dependency that is not on the branch, and a sub-workflow that the user can access',
				[
					{ ...notOnBranchWorkflow, ...usedByBlocked },
					{ ...archivedWorkflow, ...usedByBlocked },
				],
				'1 issue needs your action. 1 is outside your access.',
			],
		])(
			'should show one amber marker for a workflow with an issue and %s',
			(_case, others, text) => {
				const { getAllByTestId } = renderBlocked(outside, [unsharedCredential, ...others]);

				const workflow = row(getAllByTestId, 'workflow:w1');
				expect(workflow.getByTestId('promotion-preview-tree-blocker')).toHaveAccessibleName(text);
				expect(
					workflow.queryByTestId('promotion-preview-tree-dependencies'),
				).not.toBeInTheDocument();
			},
		);
	});

	describe('missing dependencies', () => {
		const renderWithMissing = (
			dependencies = [
				otherProjectCredential,
				outsideAccessWorkflow,
				{ ...personalCredential, consumers: otherProjectCredential.consumers },
			],
			direction: 'promote' | 'apply' = 'promote',
		) => {
			const selected = new Set(['workflow:w1', 'workflow:w3']);
			return renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree,
					graph,
					selected,
					inclusion: resolveInclusion(graph, selected),
					disabled: new Set(),
					locked: false,
					direction,
					blockers: indexBlockers([]),
					missingDependencies: indexByWorkflow(dependencies),
				},
			});
		};

		it('should mark a workflow that uses missing dependencies, and keep its checkbox active', async () => {
			const { getAllByTestId, emitted } = renderWithMissing();

			// "Weekly KPI report" (w3) uses only the sub-workflow that the user cannot access.
			const outside = row(getAllByTestId, 'workflow:w3');
			const marker = outside.getByTestId('promotion-preview-tree-dependencies');
			expect(marker).toHaveAccessibleName(
				'This workflow uses 1 dependency that is outside your access. You can promote it without it.',
			);
			expect(outside.queryByTestId('promotion-preview-tree-blocker')).not.toBeInTheDocument();
			expect(outside.getByRole('checkbox')).toBeChecked();
			expect(outside.getByRole('checkbox')).toBeEnabled();

			await userEvent.click(marker);
			expect(emitted('showBlockers')).toHaveLength(1);
		});

		it('should count every missing dependency of a workflow when not all are outside the access of the user', () => {
			const { getAllByTestId } = renderWithMissing();

			expect(
				row(getAllByTestId, 'workflow:w1').getByTestId('promotion-preview-tree-dependencies'),
			).toHaveAccessibleName('3 dependencies are not included in this Promote.');
		});

		// "Invoice reconciliation" (w1) uses each of these dependencies.
		it.each([
			[
				'every dependency is outside the access of the user',
				[outsideAccessWorkflow, { ...outsideAccessWorkflow, id: 'w9', name: 'Notify finance' }],
				'This workflow uses 2 dependencies that are outside your access. You can promote it without them.',
			],
			[
				'only some dependencies are outside the access of the user',
				[otherProjectCredential, outsideAccessWorkflow],
				'2 dependencies are not included in this Promote.',
			],
			[
				'the user can access the project of the dependency',
				[otherProjectCredential],
				'1 dependency is not included in this Promote.',
			],
		])(
			'should show a warning triangle with its reason when %s',
			async (_case, dependencies, text) => {
				const { getAllByTestId, findByTestId } = renderWithMissing(dependencies);

				const marker = row(getAllByTestId, 'workflow:w1').getByTestId(
					'promotion-preview-tree-dependencies',
				);
				expect(marker.querySelector('[data-icon]')).toHaveAttribute('data-icon', 'triangle-alert');
				await userEvent.hover(marker);
				expect(await findByTestId('tooltip-content')).toHaveTextContent(text);
			},
		);

		it('should show an amber triangle for an issue that stops a workflow, and a muted one for dependencies that the Promote leaves out', () => {
			const base = billingPreview();
			const preview = {
				...base,
				resources: base.resources.map((resource) =>
					resource.key === 'workflow:w2'
						? { ...resource, movedToProject: { id: 'p2', name: 'Ops' } }
						: resource,
				),
			};
			const movedGraph = buildSelectionGraph(preview, 'promote');
			const selected = new Set(['workflow:w1']);
			const { getAllByTestId } = renderComponent({
				pinia: createTestingPinia(),
				// The stub shows the color of an icon, which the test DOM does not keep.
				global: {
					stubs: {
						N8nIcon: {
							props: ['icon', 'color'],
							template: '<i :data-icon="icon" :data-color="color" />',
						},
					},
				},
				props: {
					tree: buildPreviewTree(preview, { shared: 'shared' }),
					graph: movedGraph,
					selected,
					inclusion: resolveInclusion(movedGraph, selected),
					disabled: new Set(['workflow:w2']),
					locked: false,
					direction: 'promote',
					blockers: indexBlockers(crossProjectMoveBlockers(movedGraph)),
					missingDependencies: indexByWorkflow([otherProjectCredential]),
				},
			});

			const icon = (key: string, marker: string) =>
				row(getAllByTestId, key).getByTestId(marker).querySelector('[data-icon]');
			expect(icon('workflow:w2', 'promotion-preview-tree-blocker')).toHaveAttribute(
				'data-color',
				'warning',
			);
			expect(icon('workflow:w1', 'promotion-preview-tree-dependencies')).toHaveAttribute(
				'data-color',
				'text-light',
			);
			for (const marker of [
				icon('workflow:w2', 'promotion-preview-tree-blocker'),
				icon('workflow:w1', 'promotion-preview-tree-dependencies'),
			]) {
				expect(marker).toHaveAttribute('data-icon', 'triangle-alert');
			}
		});

		// "Weekly KPI report" (w3) uses each of these dependencies of an Apply.
		const anotherNotOnBranch = { ...notOnBranchWorkflow, id: 'w13', name: 'Close ledger' };
		const usedByKpiReport = { ...archivedWorkflow, consumers: notOnBranchWorkflow.consumers };
		it.each([
			[
				'no dependency is on the branch',
				[notOnBranchWorkflow, anotherNotOnBranch],
				'This workflow uses 2 dependencies that are outside your access. You can apply it without them.',
			],
			[
				'every dependency is outside the access of the user',
				[unreachableWorkflow],
				'This workflow uses 1 dependency that is outside your access. You can apply it without it.',
			],
			[
				'a dependency is outside the access of the user and another is not on the branch',
				[unreachableWorkflow, notOnBranchWorkflow],
				'This workflow uses 2 dependencies that are outside your access. You can apply it without them.',
			],
			[
				'the user can resolve one of the dependencies',
				[usedByKpiReport, notOnBranchWorkflow],
				'2 dependencies are not usable on this instance.',
			],
		])('should mark a workflow of an Apply when %s', (_case, dependencies, message) => {
			const { getAllByTestId } = renderWithMissing(dependencies, 'apply');

			const marker = row(getAllByTestId, 'workflow:w3').getByTestId(
				'promotion-preview-tree-dependencies',
			);
			expect(marker).toHaveAccessibleName(message);
			expect(marker.querySelector('[data-icon]')).toHaveAttribute('data-icon', 'triangle-alert');
		});

		it.each([
			[true, '1 dependency is not included in this Promote.'],
			[
				false,
				'This workflow uses 1 dependency that is outside your access. You can promote it without it.',
			],
		])(
			'should mark a workflow of a Promote that uses a personal credential, when the user can access it is %s',
			(accessible, message) => {
				const { getAllByTestId } = renderWithMissing([{ ...personalCredential, accessible }]);

				expect(
					row(getAllByTestId, 'workflow:w3').getByTestId('promotion-preview-tree-dependencies'),
				).toHaveAccessibleName(message);
			},
		);

		it('should show no marker on a workflow without missing dependencies', () => {
			const { getAllByTestId, queryAllByTestId } = renderWithMissing();

			expect(
				row(getAllByTestId, 'workflow:w2').queryByTestId('promotion-preview-tree-dependencies'),
			).not.toBeInTheDocument();
			expect(queryAllByTestId('promotion-preview-tree-dependencies')).toHaveLength(2);
		});
	});

	it('should lock a renamed folder as required while a workflow inside it is selected', async () => {
		const { getAllByTestId, findByTestId } = render(['workflow:w1']);
		const folder = row(getAllByTestId, 'folder:f1');

		expect(folder.getByRole('checkbox')).toBeChecked();
		expect(folder.getByRole('checkbox')).toBeDisabled();
		// "Payment reminders" is in the folder too, but it is not selected.
		await userEvent.hover(folder.getByTestId('promotion-preview-tree-required'));
		expect(await findByTestId('tooltip-content')).toHaveTextContent(
			'Required by Invoice reconciliation',
		);
	});

	it('should toggle only the folder itself when users click its checkbox', async () => {
		const selectableFolder = billingPreview({
			resources: billingPreview().resources.map((r) =>
				r.key === 'folder:f1' ? { ...r, selectable: true } : r,
			),
		});
		const folderGraph = buildSelectionGraph(selectableFolder, 'promote');
		const selected = new Set<string>();
		const { getAllByTestId, emitted } = renderComponent({
			pinia: createTestingPinia(),
			props: {
				tree: buildPreviewTree(selectableFolder, { shared: 'shared' }),
				graph: folderGraph,
				selected,
				inclusion: resolveInclusion(folderGraph, selected),
				disabled: new Set(),
				locked: false,
				direction: 'promote',
				blockers: indexBlockers([]),
			},
		});

		await userEvent.click(row(getAllByTestId, 'folder:f1').getByRole('checkbox'));

		expect(emitted('toggle')).toEqual([['folder:f1']]);
	});

	describe('groups, hints and the summary', () => {
		const group = (getAllByTestId: (id: string) => HTMLElement[], id: string) => {
			const match = getAllByTestId('promotion-preview-tree-group').find(
				(element) => element.dataset.groupId === id,
			);
			if (!match) throw new Error(`No group ${id}`);
			return within(match);
		};

		it('should show "Select all" without a count of selected changes', () => {
			const selected = new Set(['workflow:w1']);
			const { queryByTestId, getByText } = renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree,
					graph,
					selected,
					inclusion: resolveInclusion(graph, selected),
					disabled: new Set(),
					locked: false,
					direction: 'promote',
					blockers: indexBlockers([]),
				},
			});

			expect(getByText('Select all')).toBeInTheDocument();
			expect(queryByTestId('promotion-preview-counts')).not.toBeInTheDocument();
		});

		it('should show the total of each section after its name, whatever the selection', () => {
			const { getAllByTestId } = render(['workflow:w1']);

			expect(
				group(getAllByTestId, 'section:project:p1').getByTestId('promotion-preview-group-total'),
			).toHaveTextContent('(8)');
			expect(
				group(getAllByTestId, 'section:shared').getByTestId('promotion-preview-group-total'),
			).toHaveTextContent('(3)');
			expect(
				group(getAllByTestId, 'section:project:p1').queryByText(/of \d+ selected/),
			).not.toBeInTheDocument();
		});

		it('should hide the rows of a collapsed project and show how much of it is selected', async () => {
			const { getAllByTestId, queryAllByTestId } = render(['workflow:w1']);
			const project = () => group(getAllByTestId, 'section:project:p1');
			const keys = () =>
				queryAllByTestId('promotion-preview-tree-row').map(
					(element) => element.dataset.resourceKey,
				);

			await userEvent.click(project().getByTestId('promotion-preview-group-collapse'));

			expect(keys()).toEqual(['workflow:w9', 'variable:global:API_URL', 'tag:g1']);
			// "Invoice reconciliation" with its folder, table and credential: 4 of the 8 project rows.
			expect(project().getByTestId('promotion-preview-group-total')).toHaveTextContent('(4/8)');
			expect(project().getByTestId('promotion-preview-group-collapse')).toHaveAttribute(
				'aria-expanded',
				'false',
			);

			await userEvent.click(project().getByTestId('promotion-preview-group-collapse'));

			expect(keys()).toContain('workflow:w1');
			expect(project().getByTestId('promotion-preview-group-total')).toHaveTextContent('(8)');
		});

		it('should send every row of the project, its changed folder included, when users click its heading checkbox', async () => {
			const { getAllByTestId, emitted } = render([]);

			await userEvent.click(
				group(getAllByTestId, 'section:project:p1').getByTestId('promotion-preview-group-checkbox'),
			);

			expect(emitted().toggleGroup).toEqual([
				[
					[
						'folder:f1',
						'workflow:w1',
						'workflow:w2',
						'workflow:w3',
						'workflow:w4',
						'dataTable:t1',
						'credential:c1',
						'credential:c2',
					],
				],
			]);
		});

		it('should show no checkbox in a list that users only read, but still the group totals', () => {
			const selected = new Set(['workflow:w1']);
			const { queryAllByTestId } = renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree,
					graph,
					selected,
					inclusion: resolveInclusion(graph, selected),
					disabled: new Set(),
					locked: true,
					direction: 'promote',
					blockers: indexBlockers([]),
					selectable: false,
				},
			});

			expect(queryAllByTestId('promotion-preview-group-checkbox')).toHaveLength(0);
			expect(queryAllByTestId('promotion-preview-group-total').length).toBeGreaterThan(0);
		});
	});
});
