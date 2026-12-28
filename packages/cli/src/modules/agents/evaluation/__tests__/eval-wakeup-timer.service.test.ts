import { MAX_PENDING_WAKEUPS_PER_THREAD } from '../../scheduling/agent-wakeup-timer.service';
import { createEvalWakeupTimerStore } from '../eval-wakeup-timer.service';

describe('createEvalWakeupTimerStore', () => {
	const pinnedNow = new Date('2027-09-13T09:00:00.000Z');
	const clock = () => pinnedNow;

	const baseParams = {
		agentId: 'agent-1',
		projectId: 'proj-1',
		resourceId: 'eval-user-1',
		principalHash: null,
		executionId: null,
	};

	it('schedules, lists in wakeAt order, and scopes pending timers per thread', async () => {
		const store = createEvalWakeupTimerStore();
		const service = store.service(clock);

		const later = await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-a',
			wakeAt: new Date('2027-09-14T09:00:00.000Z'),
			reason: 'Morning follow-up',
			mode: 'same_session',
		});
		const earlier = await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-a',
			wakeAt: new Date('2027-09-13T09:30:00.000Z'),
			reason: 'Check build status',
			mode: 'same_session',
		});
		await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-b',
			wakeAt: new Date('2027-09-13T10:00:00.000Z'),
			reason: 'Other thread timer',
			mode: 'new_session',
		});

		const threadATimers = await service.listPendingForThread('thread-a');
		expect(threadATimers).toEqual([
			{
				id: earlier.id,
				wakeAt: new Date('2027-09-13T09:30:00.000Z'),
				reason: 'Check build status',
				mode: 'same_session',
				metadata: null,
			},
			{
				id: later.id,
				wakeAt: new Date('2027-09-14T09:00:00.000Z'),
				reason: 'Morning follow-up',
				mode: 'same_session',
				metadata: null,
			},
		]);

		const threadBTimers = await service.listPendingForThread('thread-b');
		expect(threadBTimers).toHaveLength(1);
		expect(threadBTimers[0].reason).toBe('Other thread timer');
		expect(threadBTimers[0].mode).toBe('new_session');
	});

	it('validates wakeAt against the injected clock rather than real wall time', async () => {
		const store = createEvalWakeupTimerStore();
		const service = store.service(clock);

		await expect(
			service.scheduleWakeup({
				...baseParams,
				threadId: 'thread-a',
				wakeAt: new Date('2027-09-13T09:00:05.000Z'),
				reason: 'Too soon',
			}),
		).rejects.toThrow('Wake time must be at least 10 seconds in the future.');

		await expect(
			service.scheduleWakeup({
				...baseParams,
				threadId: 'thread-a',
				wakeAt: new Date('2027-10-20T09:00:00.000Z'),
				reason: 'Too far',
			}),
		).rejects.toThrow('Wake time cannot be more than 30 days in the future.');
	});

	it('cancels one timer only for its owning thread and cancels all timers per thread', async () => {
		const store = createEvalWakeupTimerStore();
		const service = store.service(clock);

		const first = await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-a',
			wakeAt: new Date('2027-09-13T09:30:00.000Z'),
			reason: 'First reminder',
		});
		const second = await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-a',
			wakeAt: new Date('2027-09-13T10:00:00.000Z'),
			reason: 'Second reminder',
		});
		await service.scheduleWakeup({
			...baseParams,
			threadId: 'thread-b',
			wakeAt: new Date('2027-09-13T10:30:00.000Z'),
			reason: 'Other thread reminder',
		});

		expect(await service.cancelWakeup(first.id, 'thread-b')).toBe(false);
		expect(await service.cancelWakeup(first.id, 'thread-a')).toBe(true);
		expect(await service.cancelWakeup(first.id, 'thread-a')).toBe(false);

		expect((await service.listPendingForThread('thread-a')).map((t) => t.id)).toEqual([second.id]);

		expect(await service.cancelAllForThread('thread-a')).toBe(1);
		expect(await service.listPendingForThread('thread-a')).toEqual([]);
		expect(await service.listPendingForThread('thread-b')).toHaveLength(1);
	});

	it('enforces the per-thread pending timer limit', async () => {
		const store = createEvalWakeupTimerStore();
		const service = store.service(clock);

		for (let i = 0; i < MAX_PENDING_WAKEUPS_PER_THREAD; i++) {
			await service.scheduleWakeup({
				...baseParams,
				threadId: 'thread-a',
				wakeAt: new Date(pinnedNow.getTime() + (i + 1) * 60_000),
				reason: `Reminder ${i + 1}`,
			});
		}

		await expect(
			service.scheduleWakeup({
				...baseParams,
				threadId: 'thread-a',
				wakeAt: new Date(pinnedNow.getTime() + 3_600_000),
				reason: 'One too many',
			}),
		).rejects.toThrow(
			`This session already has ${MAX_PENDING_WAKEUPS_PER_THREAD} pending wakeup timers. Cancel one before scheduling another.`,
		);
	});
});
