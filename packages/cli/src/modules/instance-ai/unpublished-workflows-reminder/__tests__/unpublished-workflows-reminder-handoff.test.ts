// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import {
	buildUnpublishedWorkflowsReminderContextBlock,
	resolveUnpublishedWorkflowsReminderHandoff,
} from '../unpublished-workflows-reminder-handoff';
import { UnpublishedWorkflowsReminderService } from '../unpublished-workflows-reminder.service';

describe('buildUnpublishedWorkflowsReminderContextBlock', () => {
	it('names the workflow, its status and carries the publish-helper instructions', () => {
		const block = buildUnpublishedWorkflowsReminderContextBlock({
			id: 'wf-1',
			status: 'manualOnly',
			startsWithManualTrigger: true,
		});

		expect(block.startsWith('<unpublished-workflows-reminder-context>')).toBe(true);
		expect(block.endsWith('</unpublished-workflows-reminder-context>')).toBe(true);
		expect(block).toContain('`wf-1`');
		expect(block).toContain('Runs only on Execute');
		expect(block).toContain('counts as the user asking to publish');
		expect(block).toContain('<publish-helper-skill>\n# Publish helper');
		expect(block).toContain('publish_workflow');
	});

	it.each([
		{
			status: 'failed',
			startsWithManualTrigger: true,
			line: 'Status now: Last test failed: its last test ended with an error. It also starts with a manual trigger: fix it and test it first, then ask how it should start, as for **Runs only on Execute**.',
		},
		{
			status: 'failed',
			startsWithManualTrigger: false,
			line: 'Status now: Last test failed: its last test ended with an error.',
		},
		{
			status: 'needsTest',
			startsWithManualTrigger: true,
			line: 'Status now: Needs one full test: its last test passed, but only single steps ran, the workflow changed after the test, it used pinned data, or a node is not set up yet (for example a missing credential). It also starts with a manual trigger: test it first, then ask how it should start, as for **Runs only on Execute**.',
		},
		{
			status: 'manualOnly',
			startsWithManualTrigger: true,
			line: 'Status now: Runs only on Execute: it starts with a manual trigger, and its last full test of this version passed without pinned data.',
		},
	] as const)(
		'writes the status line for $status (manual trigger: $startsWithManualTrigger)',
		({ status, startsWithManualTrigger, line }) => {
			const block = buildUnpublishedWorkflowsReminderContextBlock({
				id: 'wf-1',
				status,
				startsWithManualTrigger,
			});

			expect(block.split('\n').find((l) => l.startsWith('Status now:'))).toBe(line);
		},
	);
});

describe('resolveUnpublishedWorkflowsReminderHandoff', () => {
	const projects = mock<ProjectRepository>();
	const reminder = mock<UnpublishedWorkflowsReminderService>();
	const user = mock<User>({ id: 'user-1' });
	const context = { source: 'unpublished-workflows-reminder' as const, workflowId: 'wf-1' };

	beforeEach(() => {
		vi.resetAllMocks();
		Container.set(ProjectRepository, projects);
		Container.set(UnpublishedWorkflowsReminderService, reminder);
		projects.getPersonalProjectForUser.mockResolvedValue(mock({ id: 'project-1' }));
	});

	it('uses the status that the server finds, in the personal project of the user', async () => {
		reminder.findWorkflow.mockResolvedValue({
			id: 'wf-1',
			name: 'Invoice sync',
			status: 'failed',
			updatedAt: '2026-11-20T10:00:00.000Z',
			testedAt: '2026-11-20T10:00:00.000Z',
			startsWithManualTrigger: false,
		});

		const block = await resolveUnpublishedWorkflowsReminderHandoff(context, user);

		expect(projects.getPersonalProjectForUser).toHaveBeenCalledWith('user-1');
		expect(reminder.findWorkflow).toHaveBeenCalledWith('project-1', 'wf-1');
		expect(block).toContain('Last test failed');
	});

	it('returns nothing for a workflow that does not qualify in that project', async () => {
		reminder.findWorkflow.mockResolvedValue(undefined);

		expect(await resolveUnpublishedWorkflowsReminderHandoff(context, user)).toBeUndefined();
	});
});
// EOF Experiment cleanup
