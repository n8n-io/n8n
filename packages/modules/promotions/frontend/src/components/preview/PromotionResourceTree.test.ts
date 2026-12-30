import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';

import {
	archivedWorkflow,
	notOnBranchCredential,
	notOnBranchDataTable,
	notOnBranchWorkflow,
	otherProjectCredential,
	outsideAccessWorkflow,
	outsideCallerPolicyWorkflow,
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
const tree = buildPreviewTree(billingPreview(), {
	workflows: 'workflows',
	workflowDependencies: 'Workflows used from other projects',
	otherProjects: 'Other projects',
	group: (id) => id,
});
const renderComponent = createComponentRenderer(PromotionResourceTree);

// The tooltip opens after a delay of 700 ms. A test that expects no tooltip moves a fake clock past it.
const hoverPastTooltipDelay = async (element: HTMLElement) => {
	vi.useFakeTimers();
	try {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await user.hover(element);
		await vi.advanceTimersByTimeAsync(800);
	} finally {
		vi.useRealTimers();
	}
};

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
				tree: buildPreviewTree(preview, {
					workflows: 'workflows',
					workflowDependencies: 'Workflows used from other projects',
					otherProjects: 'Other projects',
					group: (id) => id,
				}),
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
				tree: buildPreviewTree(preview, {
					workflows: 'workflows',
					workflowDependencies: 'Workflows used from other projects',
					otherProjects: 'Other projects',
					group: (id) => id,
				}),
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
		const renderBlocked = (
			blockerList: Blocker[],
			missing = [unsharedCredential],
			selectedKeys = ['workflow:w3'],
		) => {
			const blockers = indexBlockers(blockerList);
			const selected = new Set(selectedKeys);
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

		it('should say on the disabled checkbox of a stopped workflow why users cannot select it', async () => {
			const { getAllByTestId, findByTestId } = renderBlocked(outside);

			await userEvent.hover(
				row(getAllByTestId, 'workflow:w1').getByTestId('promotion-preview-tree-checkbox-hint'),
			);

			expect(await findByTestId('tooltip-content')).toHaveTextContent('1 issue needs your action.');
		});

		it('should not show the hint on the checkbox of a selected stopped workflow, which users can clear', async () => {
			const { getAllByTestId, queryByTestId } = renderBlocked(outside, undefined, ['workflow:w1']);
			const workflow = row(getAllByTestId, 'workflow:w1');
			expect(workflow.getByRole('checkbox')).toBeChecked();
			expect(workflow.getByRole('checkbox')).toBeEnabled();

			await hoverPastTooltipDelay(workflow.getByTestId('promotion-preview-tree-checkbox-hint'));

			expect(queryByTestId('tooltip-content')).not.toBeInTheDocument();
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

	describe('locked rows', () => {
		const lockedTree = buildPreviewTree(
			billingPreview(),
			{
				workflows: 'workflows',
				workflowDependencies: 'Workflows used from other projects',
				otherProjects: 'Other projects',
				group: (id) => id,
			},
			[
				personalCredential,
				{ ...personalCredential, id: 'c10', name: 'Other personal', accessible: false },
				otherProjectCredential,
				{ ...outsideAccessWorkflow, id: 'w9', name: 'Format currency' },
			],
		);
		const renderLocked = () => {
			const selected = new Set<string>();
			return renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree: lockedTree,
					graph,
					selected,
					inclusion: resolveInclusion(graph, selected),
					disabled: new Set(),
					locked: false,
					direction: 'promote',
					blockers: indexBlockers([]),
				},
			});
		};
		const lockedRow = (getAllByTestId: (id: string) => HTMLElement[], id: string) => {
			const match = getAllByTestId('promotion-preview-tree-locked-row').find(
				(element) => element.dataset.lockedId === id,
			);
			if (!match) throw new Error(`No locked row ${id}`);
			return within(match);
		};

		it('should show a credential that cannot be promoted as an unchecked, disabled row with a lock', () => {
			const { getAllByTestId } = renderLocked();

			const personal = lockedRow(getAllByTestId, 'locked:credential:c8');
			expect(personal.getByRole('checkbox')).not.toBeChecked();
			expect(personal.getByRole('checkbox')).toBeDisabled();
			expect(personal.getByText('Personal Gmail').className).toContain('muted');
			expect(personal.getByTestId('promotion-preview-tree-lock')).toHaveAccessibleName(
				'This credential is in a personal project. Move it to a team project to promote it.',
			);
		});

		it.each([
			[
				'locked:credential:c10',
				'This credential is in a personal project that you do not have access to. Someone with access must move it to a team project to promote it.',
			],
			[
				'locked:credential:c7',
				'This dependency is in another project. Promote it from that project.',
			],
		])('should say why the row %s is locked', async (id, reason) => {
			const { getAllByTestId, findByTestId } = renderLocked();

			lockedRow(getAllByTestId, id).getByTestId('promotion-preview-tree-lock').focus();

			expect(await findByTestId('tooltip-content')).toHaveTextContent(reason);
		});

		it('should show the project rows of other projects without a checkbox or a lock', () => {
			const { getAllByTestId } = renderLocked();

			const label = getAllByTestId('promotion-preview-tree-label-row')[0];
			expect(within(label).getByText('Other projects')).toBeInTheDocument();
			expect(within(label).queryByRole('checkbox')).not.toBeInTheDocument();
			expect(within(label).getByText('Other projects').className).not.toContain('muted');
			expect(within(label).queryByTestId('promotion-preview-tree-lock')).not.toBeInTheDocument();
		});

		it('should show a missing sub-workflow of another project without a checkbox, with a lock', () => {
			const { getAllByTestId } = renderLocked();

			const subWorkflow = row(getAllByTestId, 'workflow:w9');
			expect(subWorkflow.queryByRole('checkbox')).not.toBeInTheDocument();
			expect(subWorkflow.getByTestId('promotion-preview-tree-lock')).toHaveAccessibleName(
				'This workflow is in a project that you do not have access to, so you cannot include it.',
			);
		});

		it('should show a sub-workflow of another project that the branch holds without a checkbox or a lock', () => {
			const selected = new Set<string>();
			const { getAllByTestId } = renderComponent({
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

			const subWorkflow = row(getAllByTestId, 'workflow:w9');
			expect(subWorkflow.queryByRole('checkbox')).not.toBeInTheDocument();
			expect(subWorkflow.queryByTestId('promotion-preview-tree-lock')).not.toBeInTheDocument();
		});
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
					tree: buildPreviewTree(preview, {
						workflows: 'workflows',
						workflowDependencies: 'Workflows used from other projects',
						otherProjects: 'Other projects',
						group: (id) => id,
					}),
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

	it('should show a folder as partly selected and toggle the workflows inside it', async () => {
		const { getAllByTestId, emitted } = render(['workflow:w1']);

		const folder = row(getAllByTestId, 'folder:f1').getByRole('checkbox');
		expect(folder).toHaveAttribute('data-state', 'indeterminate');

		await userEvent.click(folder);
		expect(emitted('toggleContainer')).toEqual([['folder:f1']]);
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

		it('should show the total of each group after its name, whatever the selection', () => {
			const { getAllByTestId } = render(['workflow:w1']);

			expect(
				group(getAllByTestId, 'section:workflows').getByTestId('promotion-preview-group-total'),
			).toHaveTextContent('(4)');
			expect(
				group(getAllByTestId, 'group:credential').getByTestId('promotion-preview-group-total'),
			).toHaveTextContent('(2)');
			expect(
				group(getAllByTestId, 'section:workflows').queryByText(/of \d+ selected/),
			).not.toBeInTheDocument();
		});

		it('should count the locked rows of a group in Apply, and say why each one is locked', () => {
			const applyGraph = buildSelectionGraph(billingPreview(), 'apply');
			// "w9" is on this instance, in a project that the user can access. It refuses its callers.
			const accessibleWorkflow = {
				...outsideCallerPolicyWorkflow,
				id: 'w9',
				group: 'needs-action' as const,
				accessible: true,
			};
			const { getAllByTestId } = renderComponent({
				pinia: createTestingPinia(),
				props: {
					tree: buildPreviewTree(
						billingPreview(),
						{
							workflows: 'workflows',
							workflowDependencies: 'Workflows used from other projects',
							otherProjects: 'Other projects',
							group: (id) => id,
						},
						[
							notOnBranchCredential,
							notOnBranchDataTable,
							notOnBranchWorkflow,
							outsideCallerPolicyWorkflow,
							accessibleWorkflow,
						],
					),
					graph: applyGraph,
					selected: new Set<string>(),
					inclusion: resolveInclusion(applyGraph, new Set()),
					disabled: new Set(),
					locked: false,
					direction: 'apply',
					blockers: indexBlockers([]),
				},
			});

			const total = (id: string) =>
				group(getAllByTestId, id).getByTestId('promotion-preview-group-total');
			expect(total('group:credential')).toHaveTextContent('(3)');
			expect(total('group:dataTable')).toHaveTextContent('(2)');

			const lockOf = (id: string) => {
				const match = getAllByTestId('promotion-preview-tree-locked-row').find(
					(element) => element.dataset.lockedId === id,
				);
				if (!match) throw new Error(`No locked row for ${id}`);
				return within(match).getByTestId('promotion-preview-tree-lock');
			};
			expect(lockOf('locked:credential:c9')).toHaveAccessibleName(
				'This credential is in a project that you do not have access to, so you cannot add it.',
			);
			expect(lockOf('locked:dataTable:dt9')).toHaveAccessibleName(
				'This data table is not in this project or on the branch. Workflows that use it will fail.',
			);
			expect(lockOf('locked:workflow:w12')).toHaveAccessibleName(
				'This workflow is in a project that you do not have access to, so you cannot add it.',
			);
			expect(lockOf('locked:workflow:w10')).toHaveAccessibleName(
				'This workflow does not accept calls from the workflows that use it. Someone with access must change its caller policy.',
			);
			expect(
				row(getAllByTestId, 'workflow:w9').getByTestId('promotion-preview-tree-lock'),
			).toHaveAccessibleName(
				'This workflow does not accept calls from the workflows that use it. Change its caller policy to let them run.',
			);
		});

		it('should send the workflows of the group when users click its checkbox', async () => {
			const { getAllByTestId, emitted } = render([]);

			await userEvent.click(
				group(getAllByTestId, 'section:workflows').getByTestId('promotion-preview-group-checkbox'),
			);

			expect(emitted().toggleGroup).toEqual([
				[['workflow:w1', 'workflow:w2', 'workflow:w3', 'workflow:w4']],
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
