import { ExecutionLedgerFoldTask } from '../execution-ledger-fold.task';
import type { ExecutionLedgerFoldService } from '../execution-ledger-fold.service';

describe('ExecutionLedgerFoldTask', () => {
	const build = () => {
		const fold = vi.fn().mockResolvedValue(undefined);
		const task = new ExecutionLedgerFoldTask({ fold } as unknown as ExecutionLedgerFoldService);
		return { task, fold };
	};

	it('is named execution-ledger-fold', () => {
		expect(build().task.name).toBe('execution-ledger-fold');
	});

	it('runs every 5 seconds', () => {
		expect(build().task.schedule).toMatchObject({ kind: 'interval', intervalSeconds: 5 });
	});

	it('runs on the leader timer with a run on takeover', () => {
		expect(build().task.target).toEqual({
			scope: 'cluster',
			leaderTimer: { runOnTakeover: true },
		});
	});

	it('passes a 4000 ms budget to the fold', async () => {
		const { task, fold } = build();
		const signal = new AbortController().signal;

		await task.run(signal);

		expect(fold).toHaveBeenCalledWith(signal, 4000);
	});
});
