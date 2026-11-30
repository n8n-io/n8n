// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { UnpublishedWorkflowsReminderDayDto } from '../unpublished-workflows-reminder.dto';

describe('UnpublishedWorkflowsReminderDayDto', () => {
	it.each(['2026-11-30', '2028-02-29', '9999-12-31'])('accepts the calendar day %s', (day) => {
		expect(UnpublishedWorkflowsReminderDayDto.safeParse({ day }).success).toBe(true);
	});

	it.each(['2026-02-30', '2026-13-01', '2026-11-3', 'today'])('rejects %s', (day) => {
		expect(UnpublishedWorkflowsReminderDayDto.safeParse({ day }).success).toBe(false);
	});
});
// EOF Experiment cleanup
