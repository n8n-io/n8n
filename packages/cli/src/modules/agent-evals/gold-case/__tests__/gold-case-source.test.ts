import { mock } from 'vitest-mock-extended';

import { DbGoldCaseSource } from '../gold-case-source';
import type { GoldCaseRepository, GoldCaseRow } from '../../repositories/gold-case.repository';

const row = (id: string, state: 'gold' | 'rejected') => ({ id, state }) as GoldCaseRow;

describe('DbGoldCaseSource', () => {
	const repository = mock<GoldCaseRepository>();
	const source = new DbGoldCaseSource(repository);

	it('lists only the gold cases of an agent', async () => {
		repository.listByAgent.mockResolvedValue([row('a', 'gold'), row('b', 'rejected')]);

		expect((await source.listForAgent('agent-1')).map((r) => r.id)).toEqual(['a']);
		expect(repository.listByAgent).toHaveBeenCalledWith('agent-1');
	});

	it('loads only the gold cases among the ids, so a rejected case is never run', async () => {
		repository.findByIds.mockResolvedValue([row('a', 'gold'), row('b', 'rejected')]);

		expect((await source.load('agent-1', ['a', 'b'])).map((r) => r.id)).toEqual(['a']);
		expect(repository.findByIds).toHaveBeenCalledWith('agent-1', ['a', 'b']);
	});
});
