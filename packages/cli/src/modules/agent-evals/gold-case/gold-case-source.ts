import { Service } from '@n8n/di';

import { GoldCaseRepository, type GoldCaseRow } from '../repositories/gold-case.repository';

/**
 * Where a comparison gets the gold cases to replay. Only gold cases are returned: a rejected case is
 * never run, also when its id is named. Another source (a different store) replaces this one without
 * a change to the comparison.
 */
export interface GoldCaseSource {
	listForAgent(agentId: string): Promise<GoldCaseRow[]>;
	load(agentId: string, ids: string[]): Promise<GoldCaseRow[]>;
}

@Service()
export class DbGoldCaseSource implements GoldCaseSource {
	constructor(private readonly repository: GoldCaseRepository) {}

	async listForAgent(agentId: string): Promise<GoldCaseRow[]> {
		return (await this.repository.listByAgent(agentId)).filter((row) => row.state === 'gold');
	}

	async load(agentId: string, ids: string[]): Promise<GoldCaseRow[]> {
		return (await this.repository.findByIds(agentId, ids)).filter((row) => row.state === 'gold');
	}
}
