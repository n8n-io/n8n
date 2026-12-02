// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type { WorkflowResource } from '@/Interface';

import { useUnpublishedWorkflowsReminderCardWorkflow } from './useUnpublishedWorkflowsReminderCardWorkflow';

const getShownWorkflow = vi.fn();
vi.mock(
	'@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store',
	() => ({
		useUnpublishedWorkflowsReminderStore: () => ({ getShownWorkflow }),
	}),
);

const card = (overrides: Partial<WorkflowResource> = {}) =>
	({
		id: 'wf-1',
		name: 'Renamed workflow',
		activeVersionId: null,
		isArchived: false,
		readOnly: false,
		...overrides,
	}) as WorkflowResource;

describe('useUnpublishedWorkflowsReminderCardWorkflow', () => {
	beforeEach(() => {
		getShownWorkflow.mockReturnValue({ id: 'wf-1', name: 'Old name', status: 'failed' });
	});

	it('frames a shown workflow with its status and its current name', () => {
		expect(useUnpublishedWorkflowsReminderCardWorkflow(card(), false).value).toMatchObject({
			status: 'failed',
			name: 'Renamed workflow',
		});
	});

	it.each([
		['published', card({ activeVersionId: 'v1' }), false],
		['archived', card({ isArchived: true }), false],
		['read-only for the user', card({ readOnly: true }), false],
		['in a read-only environment', card(), true],
	])('does not frame a %s workflow', (_, workflow, readOnlyEnv) => {
		expect(
			useUnpublishedWorkflowsReminderCardWorkflow(workflow, readOnlyEnv).value,
		).toBeUndefined();
	});
});
// EOF Experiment cleanup
