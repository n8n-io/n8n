// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type {
	UnpublishedWorkflowsReminderCandidate,
	UnpublishedWorkflowsReminderWorkflowStatus,
} from '@n8n/api-types';

import {
	detectUnpublishedWorkflowsReminderReturn,
	selectUnpublishedWorkflowsReminderWorkflows,
} from './unpublishedWorkflowsReminder.utils';

const workflow = (
	id: string,
	status: UnpublishedWorkflowsReminderWorkflowStatus,
	updatedAt: string,
): UnpublishedWorkflowsReminderCandidate => ({
	id,
	name: id,
	status,
	updatedAt,
	testedAt: '2026-11-19T10:00:00.000Z',
});

/** In the server order: the most recently tested first. */
const candidates = [
	workflow('new-failed', 'failed', '2026-11-23T00:00:00.000Z'),
	workflow('new-ready', 'ready', '2026-11-20T00:00:00.000Z'),
	workflow('manual', 'manualOnly', '2026-11-10T00:00:00.000Z'),
	workflow('old-failed', 'failed', '2026-11-02T00:00:00.000Z'),
	workflow('old-ready', 'ready', '2026-11-01T00:00:00.000Z'),
];

describe('selectUnpublishedWorkflowsReminderWorkflows', () => {
	it('puts ready runs first and failed runs last, and keeps 3 in the server order', () => {
		expect(selectUnpublishedWorkflowsReminderWorkflows(candidates).map(({ id }) => id)).toEqual([
			'new-ready',
			'old-ready',
			'manual',
		]);
	});

	it('puts workflows that need one full test after ready ones and before manual ones', () => {
		expect(
			selectUnpublishedWorkflowsReminderWorkflows([
				workflow('manual', 'manualOnly', '2026-11-23T00:00:00.000Z'),
				workflow('needs-test', 'needsTest', '2026-11-22T00:00:00.000Z'),
				workflow('ready', 'ready', '2026-11-01T00:00:00.000Z'),
			]).map(({ id }) => id),
		).toEqual(['ready', 'needs-test', 'manual']);
	});
});

describe('detectUnpublishedWorkflowsReminderReturn', () => {
	const signup = '2026-11-20T10:00:00.000Z';
	const at = (iso: string) => new Date(iso).getTime();

	it('starts a later session on the first activity after 30 idle minutes', () => {
		const lastActiveAt = at('2026-11-20T10:20:00.000Z');
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt,
				userCreatedAt: signup,
				now: at('2026-11-20T10:49:00.000Z'),
			}),
		).toBeNull();
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt,
				userCreatedAt: signup,
				now: at('2026-11-20T10:52:00.000Z'),
			}),
		).toEqual({ trigger: 'idle_return', idleMinutes: 32 });
	});

	it('counts a new browser once the account is 30 minutes old', () => {
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt: undefined,
				userCreatedAt: signup,
				now: at('2026-11-20T10:29:00.000Z'),
			}),
		).toBeNull();
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt: undefined,
				userCreatedAt: signup,
				now: at('2026-11-20T10:30:00.000Z'),
			}),
		).toEqual({ trigger: 'new_browser', idleMinutes: null });
	});

	it('does not count a new browser without a valid signup date', () => {
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt: undefined,
				userCreatedAt: undefined,
				now: Date.now(),
			}),
		).toBeNull();
		expect(
			detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt: undefined,
				userCreatedAt: 'not a date',
				now: Date.now(),
			}),
		).toBeNull();
	});
});
// EOF Experiment cleanup
