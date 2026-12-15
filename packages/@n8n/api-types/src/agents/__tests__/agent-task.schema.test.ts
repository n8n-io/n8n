import { agentTaskSchema } from '../agent-task.schema';
import { CreateAgentTaskDto, UpdateAgentTaskDto } from '../dto';

const body = { name: 'Review', objective: 'Check the report' };
const runAt = '2024-02-29T10:00:00+01:00';
const cronExpression = '0 9 * * *';

describe('Agent task schedules', () => {
	it('accepts past one-off schedules and legacy recurring tasks', () => {
		expect(agentTaskSchema.parse({ ...body, runAt })).toEqual({ ...body, runAt });
		expect(agentTaskSchema.parse({ ...body, cronExpression })).toEqual({ ...body, cronExpression });
	});

	it.each([{}, { cronExpression: null, runAt: null }, { cronExpression, runAt }])(
		'requires exactly one schedule in a saved body: %j',
		(schedule) => {
			expect(agentTaskSchema.safeParse({ ...body, ...schedule }).success).toBe(false);
		},
	);

	it('keeps explicit schedule changes on create and patch', () => {
		expect(CreateAgentTaskDto.parse({ ...body, runAt, cronExpression: null })).toMatchObject({
			runAt,
			cronExpression: null,
		});
		expect(UpdateAgentTaskDto.parse({ runAt: null, cronExpression })).toEqual({
			runAt: null,
			cronExpression,
		});
		expect(UpdateAgentTaskDto.parse({ runAt })).toEqual({ runAt });
	});

	it.each([
		'2025-02-29T10:00:00Z',
		'2024-02-29T10:00:00',
		'2024-02-29T10:00:00+24:00',
		'2024-02-29T10:00:00-05:60',
	])('rejects an invalid timestamp: %s', (timestamp) => {
		expect(CreateAgentTaskDto.safeParse({ ...body, runAt: timestamp }).success).toBe(false);
		expect(UpdateAgentTaskDto.safeParse({ runAt: timestamp }).success).toBe(false);
	});
});
