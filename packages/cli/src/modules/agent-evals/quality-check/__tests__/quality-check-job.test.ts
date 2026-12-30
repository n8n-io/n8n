import {
	isQualityCheckJobPayload,
	qualityCheckCron,
	qualityCheckJobName,
} from '../quality-check-job';

const fields = (cron: string) => cron.split(' ');

describe('qualityCheckCron', () => {
	it('gives the same weekly cron for the same agent', () => {
		expect(qualityCheckCron('weekly', 'agent-1')).toBe(qualityCheckCron('weekly', 'agent-1'));
	});

	it('gives a six-field weekly cron with one weekday', () => {
		const [second, minute, hour, day, month, weekday] = fields(
			qualityCheckCron('weekly', 'agent-1'),
		);

		expect(Number(second)).toBeLessThan(60);
		expect(Number(minute)).toBeLessThan(60);
		expect(Number(hour)).toBeLessThan(24);
		expect(day).toBe('*');
		expect(month).toBe('*');
		expect(Number(weekday)).toBeGreaterThanOrEqual(0);
		expect(Number(weekday)).toBeLessThanOrEqual(6);
	});

	it('gives a monthly cron on a day from 1 to 28', () => {
		const [, , , day, month, weekday] = fields(qualityCheckCron('monthly', 'agent-1'));

		expect(Number(day)).toBeGreaterThanOrEqual(1);
		expect(Number(day)).toBeLessThanOrEqual(28);
		expect(month).toBe('*');
		expect(weekday).toBe('*');
	});

	it('spreads agents over the week', () => {
		const crons = new Set(
			Array.from({ length: 10 }, (_, index) => qualityCheckCron('weekly', `agent-${index}`)),
		);

		expect(crons.size).toBeGreaterThan(1);
	});
});

describe('quality check job', () => {
	it('names the job of an agent', () => {
		expect(qualityCheckJobName('agent-1')).toBe('agent-quality-check:agent-1');
	});

	it('accepts only a payload with an agent id', () => {
		expect(isQualityCheckJobPayload({ agentId: 'agent-1' })).toBe(true);
		expect(isQualityCheckJobPayload({ agentId: '' })).toBe(false);
		expect(isQualityCheckJobPayload({})).toBe(false);
		expect(isQualityCheckJobPayload(null)).toBe(false);
	});
});
