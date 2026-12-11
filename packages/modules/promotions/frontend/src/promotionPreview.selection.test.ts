import type { PromotionPreviewCheck } from '@n8n/api-types';

import { usedBy } from './__tests__/missingDependencies.fixtures';
import { billingPreview, billingResources, resource } from './__tests__/preview.fixtures';
import {
	applyPreview,
	buildSelectionGraph,
	clearSelection,
	includedChangeCount,
	initialSelectionState,
	resolveInclusion,
	selectionCheck,
	toggleContainer,
	toggleSelection,
	type SelectionState,
} from './promotionPreview.selection';

const { reconciliation, reminders, kpiReport, formatCurrency, payments } = billingResources;
const graph = buildSelectionGraph(billingPreview(), 'promote');
const emptyCheck: PromotionPreviewCheck = {
	missingProjects: [],
	missingBindings: [],
	accessRequirements: [],
	conflicts: [],
	warnings: [],
	missingDependencies: [],
	movedWorkflows: [],
	movedFolders: [],
};
const selectedState = (...keys: string[]): SelectionState => ({
	mode: 'custom',
	selected: new Set(keys),
});

describe('promotion preview selection', () => {
	it('should include a shared table once and keep it while any workflow that uses it is selected', () => {
		let state = selectedState(reconciliation.key, reminders.key);
		let inclusion = resolveInclusion(graph, state.selected);
		expect(inclusion.reasons.get('dataTable:t1')).toEqual({
			kind: 'required',
			by: [reconciliation.key, reminders.key],
		});
		// Both workflows, their folder, the table, the credential and the tag.
		expect(inclusion.included.size).toBe(6);
		// The workflow, the folder rename and the table.
		expect(includedChangeCount(graph, inclusion)).toBe(3);

		state = toggleSelection(state, graph, reconciliation.key);
		inclusion = resolveInclusion(graph, state.selected);
		expect(inclusion.reasons.get('dataTable:t1')).toEqual({
			kind: 'required',
			by: [reminders.key],
		});
		expect(inclusion.included).toEqual(new Set([reminders.key, 'folder:f1', 'dataTable:t1']));
	});

	it('should leave a called sub-workflow and its dependencies out until the user selects it', () => {
		let state = selectedState(reconciliation.key);
		let inclusion = resolveInclusion(graph, state.selected);
		expect(inclusion.reasons.get(formatCurrency.key)).toEqual({
			kind: 'calledOnly',
			by: [reconciliation.key],
		});
		expect(inclusion.included).toEqual(
			new Set([reconciliation.key, 'folder:f1', 'dataTable:t1', 'credential:c1', 'tag:g1']),
		);

		state = toggleSelection(state, graph, formatCurrency.key);
		state = toggleSelection(state, graph, reconciliation.key);
		inclusion = resolveInclusion(graph, state.selected);
		expect(inclusion.reasons.get(formatCurrency.key)).toEqual({ kind: 'selected' });
		expect(inclusion.reasons.get('credential:c2')).toEqual({
			kind: 'required',
			by: [formatCurrency.key],
		});
		expect(inclusion.reasons.get('workflow:w9')).toEqual({
			kind: 'calledOnly',
			by: [formatCurrency.key],
		});
	});

	it('should include a changed folder with a selected workflow inside it, but not an unchanged one', () => {
		const inclusion = resolveInclusion(graph, new Set([reconciliation.key, kpiReport.key]));

		expect(inclusion.reasons.get('folder:f1')).toEqual({
			kind: 'container',
			by: [reconciliation.key],
		});
		// "Reports" holds the selected KPI report but does not change, so it stays structure only.
		expect(inclusion.included).toEqual(
			new Set([
				reconciliation.key,
				kpiReport.key,
				'folder:f1',
				'dataTable:t1',
				'credential:c1',
				'tag:g1',
				'variable:global:API_URL',
			]),
		);
	});

	it('should include a new or renamed folder on Apply only with a selected workflow inside it', () => {
		const incoming = buildSelectionGraph(
			billingPreview({
				resources: [
					billingResources.project,
					payments,
					{ ...reconciliation, parentKey: 'project:p1' },
					{ ...billingResources.reports, change: 'added' },
					kpiReport,
				],
				dependencies: [],
			}),
			'apply',
		);

		const inclusion = resolveInclusion(incoming, new Set([reconciliation.key]));

		// The selected workflow is at the project root, so Apply neither creates "Reports" nor renames
		// "Payments".
		expect(inclusion.included).toEqual(new Set([reconciliation.key]));
	});

	it('should select a renamed folder with its workflows, and keep only the folder when its workflows are cleared', () => {
		const renamedFolder = { ...payments, selectable: true };
		const withFolder = buildSelectionGraph(
			billingPreview({
				resources: billingPreview().resources.map((r) =>
					r.key === payments.key ? renamedFolder : r,
				),
			}),
			'promote',
		);
		const check = (selected: ReadonlySet<string>) =>
			selectionCheck(withFolder, renamedFolder, {
				selected,
				inclusion: resolveInclusion(withFolder, selected),
				disabled: new Set(),
				locked: false,
			});

		let state = selectedState(reconciliation.key);
		expect(check(state.selected)).toMatchObject({ checked: false, indeterminate: true });

		state = toggleContainer(state, withFolder, payments.key);
		expect(state.selected).toEqual(new Set([payments.key, reconciliation.key, reminders.key]));
		expect(check(state.selected)).toMatchObject({ checked: true, indeterminate: false });

		state = toggleSelection(state, withFolder, reconciliation.key);
		state = toggleSelection(state, withFolder, reminders.key);
		expect(state.selected).toEqual(new Set([payments.key]));
		expect(check(state.selected)).toMatchObject({ checked: false, indeterminate: true });
	});

	it('should include a renamed project with any selection, on Promote and on Apply', () => {
		const renamedProject = {
			...billingResources.project,
			previousName: 'Old billing',
			change: 'modified' as const,
			selectable: true,
		};
		const preview = billingPreview({
			resources: billingPreview().resources.map((r) =>
				r.key === renamedProject.key ? renamedProject : r,
			),
		});

		for (const direction of ['promote', 'apply'] as const) {
			const inclusion = resolveInclusion(
				buildSelectionGraph(preview, direction),
				new Set([kpiReport.key]),
			);
			expect(inclusion.included.has(renamedProject.key)).toBe(true);
		}
	});

	it('should select every changed workflow on load until the user changes the selection', () => {
		const { state } = applyPreview(initialSelectionState, graph);

		// "Format currency" is unchanged, so it is only context. "Payment reminders" is unchanged
		// too, but the changed "Invoices" table travels only with it.
		expect(state.selected).toEqual(new Set([reconciliation.key, reminders.key, kpiReport.key]));

		const smallerGraph = buildSelectionGraph(
			billingPreview({
				resources: billingPreview().resources.filter((r) => r.key !== kpiReport.key),
			}),
			'promote',
		);
		expect(applyPreview(state, smallerGraph).state.selected).toEqual(
			new Set([reconciliation.key, reminders.key]),
		);
	});

	it('should select the unchanged workflows that carry a changed data table on load', () => {
		const preview = billingPreview();
		// Only the "Invoices" table changed. It travels with the workflows that use it.
		const resources = preview.resources
			.filter(({ type }) => type !== 'variable')
			.map((entry) =>
				entry.type === 'workflow' || entry.type === 'folder'
					? { ...entry, change: 'unchanged' as const }
					: entry,
			);
		for (const direction of ['promote', 'apply'] as const) {
			const tableOnly = buildSelectionGraph({ ...preview, resources }, direction);
			const { selected } = applyPreview(initialSelectionState, tableOnly).state;

			expect(selected).toEqual(new Set([reconciliation.key, reminders.key]));
		}
	});

	it('should leave a changed credential selectable when only unchanged workflows use it', () => {
		const preview = billingPreview();
		const renamed = resource({
			key: 'credential:c9',
			name: 'CRM key',
			previousName: 'CRM key 2',
			parentKey: 'project:p1',
			change: 'modified',
			selectable: true,
		});
		for (const direction of ['promote', 'apply'] as const) {
			const withCredential = buildSelectionGraph(
				{
					...preview,
					resources: [...preview.resources, renamed],
					dependencies: [
						...preview.dependencies,
						{ workflowKey: formatCurrency.key, resourceKey: renamed.key, included: true },
					],
				},
				direction,
			);
			const { selected } = applyPreview(initialSelectionState, withCredential).state;

			expect(selected.has(formatCurrency.key)).toBe(false);
			expect(selected.has(renamed.key)).toBe(true);
			expect(
				selectionCheck(withCredential, renamed, {
					selected,
					inclusion: resolveInclusion(withCredential, selected),
					disabled: new Set(),
					locked: false,
				}),
			).toMatchObject({ checked: true, disabled: false });
		}
	});

	it('should leave out of an Apply a missing credential that is outside the user access, and still name the workflow that uses it', () => {
		const preview = billingPreview();
		const outside = resource({
			key: 'credential:c7',
			name: 'Lib key',
			change: 'added',
		});
		const withOutside = {
			...preview,
			resources: [...preview.resources, outside],
			dependencies: [
				...preview.dependencies,
				{ workflowKey: reconciliation.key, resourceKey: outside.key, included: true },
			],
			check: {
				...emptyCheck,
				missingDependencies: [
					{
						kind: 'credential' as const,
						id: 'c7',
						name: 'Lib key',
						credentialType: 'httpHeaderAuth',
						group: 'outside-access' as const,
						reason: 'not-on-instance' as const,
						accessible: false,
						blocking: false,
						consumers: usedBy(reconciliation),
					},
				],
			},
		};
		const applyGraph = buildSelectionGraph(withOutside, 'apply');
		const selected = new Set([reconciliation.key]);
		const inclusion = resolveInclusion(applyGraph, selected);

		expect(inclusion.included.has(outside.key)).toBe(false);
		expect(
			selectionCheck(applyGraph, outside, {
				selected,
				inclusion,
				disabled: new Set(),
				locked: false,
			}),
		).toEqual({ checked: false, indeterminate: false, disabled: true });
		// The workflow, the folder rename and the table. Not the credential.
		expect(includedChangeCount(applyGraph, inclusion)).toBe(3);
		expect(applyGraph.requiredBy.get(outside.key)).toEqual([reconciliation.key]);
		expect(applyGraph.outsideAccess).toEqual(new Set([outside.key]));

		// A credential that the user can create still travels with the workflow.
		const creatable = buildSelectionGraph(
			{
				...withOutside,
				check: {
					...withOutside.check,
					missingDependencies: [
						{
							...withOutside.check.missingDependencies[0],
							group: 'needs-action' as const,
							accessible: true,
							blocking: true,
						},
					],
				},
			},
			'apply',
		);
		expect(resolveInclusion(creatable, selected).included.has(outside.key)).toBe(true);
	});

	it('should keep the user selection on refresh and report workflows that are no longer listed', () => {
		const refreshed = buildSelectionGraph(
			billingPreview({
				resources: billingPreview().resources.filter((r) => r.key !== reminders.key),
			}),
			'promote',
		);

		const result = applyPreview(selectedState(reconciliation.key, reminders.key), refreshed);
		expect(result.state.selected).toEqual(new Set([reconciliation.key]));
		expect(result.dropped).toEqual([reminders.key]);

		expect(applyPreview(clearSelection(), refreshed).state.selected.size).toBe(0);
	});

	it('should leave the project unchecked when only a credential of it is selected', () => {
		const preview = billingPreview();
		const credential = resource({
			key: 'credential:c9',
			name: 'CRM key',
			parentKey: 'project:p1',
			change: 'added',
			selectable: true,
		});
		const withCredential = buildSelectionGraph(
			{ ...preview, resources: [...preview.resources, credential] },
			'apply',
		);
		const project = withCredential.resources.get('project:p1');
		if (!project) throw new Error('missing project');
		const selected = new Set([credential.key]);

		expect(
			selectionCheck(withCredential, project, {
				selected,
				inclusion: resolveInclusion(withCredential, selected),
				disabled: new Set(),
				locked: false,
			}),
		).toMatchObject({ checked: false, indeterminate: false });
		// The project checkbox selects its workflows and folders, and leaves the credential as it is.
		const toggled = toggleContainer(selectedState(), withCredential, 'project:p1');
		expect(toggled.selected.has(credential.key)).toBe(false);
		const toggledWithCredential = toggleContainer(
			selectedState(credential.key),
			withCredential,
			'project:p1',
		);
		expect(toggledWithCredential.selected.has(credential.key)).toBe(true);
	});

	it('should leave a blocked workflow out until its blockers are resolved, and never remove a selected one', () => {
		const blocked = new Set([kpiReport.key]);

		let { state } = applyPreview(initialSelectionState, graph, blocked);
		expect(state.selected.has(kpiReport.key)).toBe(false);
		expect(toggleSelection(state, graph, kpiReport.key, blocked)).toBe(state);
		// The project counts only the workflows that users can add. A click adds the unchanged ones.
		expect(toggleContainer(state, graph, 'project:p1', blocked).selected).toEqual(
			new Set([reconciliation.key, reminders.key, formatCurrency.key]),
		);

		// The user created the missing credential, and the refreshed check has no blockers.
		state = applyPreview(state, graph).state;
		expect(state.selected.has(kpiReport.key)).toBe(true);

		// A later refresh blocks it again. It stays selected until the user clears it.
		state = applyPreview(state, graph, blocked).state;
		expect(state.selected.has(kpiReport.key)).toBe(true);
		state = toggleSelection(state, graph, kpiReport.key, blocked);
		expect(state.selected.has(kpiReport.key)).toBe(false);
	});

	it('should keep the checkbox of a selected workflow clearable after it becomes blocked, and lock every checkbox while the operation runs', () => {
		const selected = new Set([reconciliation.key, kpiReport.key]);
		const state = {
			selected,
			inclusion: resolveInclusion(graph, selected),
			disabled: new Set([kpiReport.key]),
			locked: false,
		};
		expect(selectionCheck(graph, kpiReport, state)).toEqual({
			checked: true,
			indeterminate: false,
			disabled: false,
		});

		const locked = { ...state, locked: true };
		expect(selectionCheck(graph, kpiReport, locked).disabled).toBe(true);
		expect(selectionCheck(graph, payments, locked).disabled).toBe(true);
	});
});
