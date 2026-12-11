import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import type { SelectedCredentialPlan } from '@/modules/n8n-packages/entities/credential/credential.types';

import { plannedChanges } from '../apply-preview';

/** A plan with no work, except for the selected credentials. */
function planWith(
	selected: SelectedCredentialPlan,
	updates: SelectedCredentialPlan['updates'] = [],
	forbidden: Array<{ sourceId: string; targetId: string; targetName: string }> = [],
): PackageImportPlan {
	return {
		projectPlan: { items: [] },
		scopes: [
			{
				project: { id: 'p1' },
				plan: {
					credentialPlan: { successes: new Map(), updates, failures: [], forbidden, selected },
					variablePlan: { matched: [] },
					folderPlan: { items: [] },
					tagPlan: { matched: [], creations: [], renames: [], reconciles: [] },
					dataTablePlan: {
						matched: [],
						columnAlignments: [],
						creations: [],
						updates: [],
						failures: [],
					},
				},
			},
		],
	} as unknown as PackageImportPlan;
}

describe('the planned changes of selected credentials', () => {
	it('maps each outcome of the selected-credential step to a change', () => {
		const changes = plannedChanges(
			planWith({
				missing: ['c-new'],
				updates: [
					{
						sourceId: 'c-renamed',
						targetId: 'c-renamed',
						targetName: 'Old Stripe',
						targetType: 'stripeApi',
						ownerProjectId: 'p1',
						name: 'Stripe',
						usedBy: [],
					},
				],
				unchanged: ['c-same', 'c-foreign'],
			}),
		);

		expect(Object.fromEntries(changes)).toEqual({
			'credential:c-new': { change: 'added' },
			'credential:c-renamed': { change: 'modified', previousName: 'Old Stripe' },
			'credential:c-same': { change: 'unchanged' },
			'credential:c-foreign': { change: 'unchanged' },
		});
	});

	it('keeps a workflow-credential update as modified when selected marks it unchanged', () => {
		const changes = plannedChanges(
			planWith({ missing: [], updates: [], unchanged: ['c-used'] }, [
				{
					sourceId: 'c-used',
					targetId: 'c-used',
					targetName: 'Stripe',
					targetType: 'stripeApi',
					ownerProjectId: 'p1',
					name: 'Stripe',
					usedBy: [{ kind: 'workflow', id: 'wf-1' }],
				},
			]),
		);

		expect(Object.fromEntries(changes)).toEqual({
			'credential:c-used': { change: 'modified' },
		});
	});

	it('keeps a credential that the user cannot update as unchanged', () => {
		const changes = plannedChanges(
			planWith(
				{ missing: [], updates: [], unchanged: [] },
				[],
				[{ sourceId: 'c-locked', targetId: 'c-locked', targetName: 'Payroll' }],
			),
		);

		expect(Object.fromEntries(changes)).toEqual({
			'credential:c-locked': { change: 'unchanged' },
		});
	});
});
