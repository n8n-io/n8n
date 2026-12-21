import {
	CreateAgentWakeupTimerDto,
	ListAgentWakeupTimersQueryDto,
	UpdateAgentWakeupTimerDto,
} from '../dto';

describe('AgentWakeupTimer DTO datetime validation', () => {
	const validDatetimes = [
		'2026-12-20T09:00:00Z',
		'2026-12-20T09:00:00.123Z',
		'2026-12-20T09:00:00+02:00',
		'2026-12-20T09:00:00-05:30',
		'2026-12-20T09:00:00+0200',
		'2026-12-20T09:00Z',
	];

	const invalidDatetimes = [
		['offset-less ISO string', '2026-12-20T09:00:00'],
		['free-form date string', 'Dec 20 2026'],
		['impossible calendar date', '2027-02-30T09:00:00Z'],
		['impossible timezone offset', '2026-12-20T09:00:00+25:00'],
		['date-only string', '2026-12-20'],
		['empty string', ''],
	] as const;

	it.each(validDatetimes)('accepts valid ISO-8601 datetime %s', (value) => {
		expect(
			CreateAgentWakeupTimerDto.safeParse({ wakeAt: value, reason: 'Check status' }).success,
		).toBe(true);
		expect(UpdateAgentWakeupTimerDto.safeParse({ wakeAt: value }).success).toBe(true);
		expect(ListAgentWakeupTimersQueryDto.safeParse({ from: value, to: value }).success).toBe(true);
	});

	it.each(invalidDatetimes)('rejects %s (%s)', (_label, value) => {
		expect(
			CreateAgentWakeupTimerDto.safeParse({ wakeAt: value, reason: 'Check status' }).success,
		).toBe(false);
		expect(UpdateAgentWakeupTimerDto.safeParse({ wakeAt: value }).success).toBe(false);
		expect(ListAgentWakeupTimersQueryDto.safeParse({ from: value }).success).toBe(false);
		expect(ListAgentWakeupTimersQueryDto.safeParse({ to: value }).success).toBe(false);
	});
});
