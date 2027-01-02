// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import type { UnpublishedWorkflowsReminderCandidate } from '@n8n/api-types';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import {
	UnpublishedWorkflowsReminderService,
	type ClassifiedWorkflow,
} from '../../unpublished-workflows-reminder/unpublished-workflows-reminder.service';
import { resolveManualWorkflowRunsOnItsOwnHandoff } from '../manual-workflow-runs-on-its-own-handoff';

describe('resolveManualWorkflowRunsOnItsOwnHandoff', () => {
	const projects = mock<ProjectRepository>();
	const reminder = mock<UnpublishedWorkflowsReminderService>();
	const user = mock<User>({ id: 'user-1' });
	const context = {
		source: 'manual-workflow-runs-on-its-own' as const,
		workflowId: 'wf-1',
		entry: 'toast' as const,
	};
	const workflow = (
		status: UnpublishedWorkflowsReminderCandidate['status'],
	): ClassifiedWorkflow => ({
		id: 'wf-1',
		name: 'Weekly sales report',
		status,
		updatedAt: '2026-12-08T10:00:00.000Z',
		testedAt: '2026-12-08T10:00:00.000Z',
		startsWithManualTrigger: status === 'manualOnly',
	});

	beforeEach(() => {
		vi.resetAllMocks();
		Container.set(ProjectRepository, projects);
		Container.set(UnpublishedWorkflowsReminderService, reminder);
		projects.getPersonalProjectForUser.mockResolvedValue(mock({ id: 'project-1' }));
	});

	it('briefs the Assistant to add a trigger and leave the publish to the user', async () => {
		reminder.findWorkflow.mockResolvedValue(workflow('manualOnly'));

		const block = await resolveManualWorkflowRunsOnItsOwnHandoff(context, user);

		expect(reminder.findWorkflow).toHaveBeenCalledWith('project-1', 'wf-1');
		expect(block?.startsWith('<manual-workflow-runs-on-its-own-context>')).toBe(true);
		expect(block?.endsWith('</manual-workflow-runs-on-its-own-context>')).toBe(true);
		expect(block).toContain('`wf-1`');
		expect(block).toContain('the message on the canvas');
		expect(block).toContain('**Replace** the manual trigger');
		expect(block).toContain('Do not publish the workflow');
	});

	it.each([
		['a workflow with a real trigger', workflow('ready')],
		['a workflow whose last test failed', workflow('failed')],
		['a workflow that does not qualify, for example a published one', undefined],
	])('returns nothing for %s', async (_label, found) => {
		reminder.findWorkflow.mockResolvedValue(found);

		expect(await resolveManualWorkflowRunsOnItsOwnHandoff(context, user)).toBeUndefined();
	});

	it('returns nothing for a user without a personal project', async () => {
		projects.getPersonalProjectForUser.mockResolvedValue(null);

		expect(await resolveManualWorkflowRunsOnItsOwnHandoff(context, user)).toBeUndefined();
		expect(reminder.findWorkflow).not.toHaveBeenCalled();
	});
});
// EOF Experiment cleanup
