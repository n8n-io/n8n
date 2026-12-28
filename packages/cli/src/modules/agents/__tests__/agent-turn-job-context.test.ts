import { isInAgentTurnJob, runAsAgentTurnJob } from '../queue/agent-turn-job-context';

describe('agent turn job context', () => {
	it('is set inside a job, also after an await and in work the job starts', async () => {
		expect(isInAgentTurnJob()).toBe(false);

		const seen: boolean[] = [];
		await runAsAgentTurnJob(async () => {
			seen.push(isInAgentTurnJob());
			await Promise.resolve();
			seen.push(isInAgentTurnJob());
			await new Promise<void>((resolve) =>
				setTimeout(() => {
					seen.push(isInAgentTurnJob());
					resolve();
				}, 0),
			);
		});

		expect(seen).toEqual([true, true, true]);
		expect(isInAgentTurnJob()).toBe(false);
	});
});
