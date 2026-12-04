// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { UnpublishedWorkflowsReminderShownDto } from '../unpublished-workflows-reminder.dto';

describe('UnpublishedWorkflowsReminderShownDto', () => {
	it('accepts the ids of up to 3 shown workflows', () => {
		expect(
			UnpublishedWorkflowsReminderShownDto.safeParse({ workflowIds: ['a', 'b', 'c'] }).success,
		).toBe(true);
	});

	it.each([[[]], [['a', 'b', 'c', 'd']], [['']]])('rejects %j', (workflowIds) => {
		expect(UnpublishedWorkflowsReminderShownDto.safeParse({ workflowIds }).success).toBe(false);
	});
});
// EOF Experiment cleanup
