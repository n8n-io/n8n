import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import type { WorkflowTriggerRegistrationPosition } from '@n8n/db';
import { Service } from '@n8n/di';
import type { LeaseSource, LeaseSpec, LeaseSpecPage } from '@n8n/leases';

import {
	parseWorkflowTriggerLeaseKey,
	workflowTriggerLeaseSpec,
} from './workflow-trigger-lease-kind';

const encodeCursor = (position: WorkflowTriggerRegistrationPosition) =>
	JSON.stringify([position.workflowId, position.nodeId]);

const decodeCursor = (cursor: string): WorkflowTriggerRegistrationPosition => {
	const [workflowId, nodeId] = JSON.parse(cursor) as [string, string];
	return { workflowId, nodeId };
};

@Service()
export class WorkflowTriggerLeaseSource implements LeaseSource {
	constructor(private readonly repository: WorkflowTriggerRegistrationRepository) {}

	async listDesired(keys: readonly string[]): Promise<LeaseSpec[]> {
		const positions = keys
			.map(parseWorkflowTriggerLeaseKey)
			.filter((position) => position !== undefined);
		if (positions.length === 0) return [];
		const rows = await this.repository.findByPositions(positions);
		return rows.map(workflowTriggerLeaseSpec);
	}

	async pageDesired(cursor: string | undefined, limit: number): Promise<LeaseSpecPage> {
		const after = cursor === undefined ? undefined : decodeCursor(cursor);
		// The extra row shows whether another page follows.
		const rows = await this.repository.pageAfter(after, limit + 1);
		const page = rows.slice(0, limit);
		const last = page[page.length - 1];
		return {
			specs: page.map(workflowTriggerLeaseSpec),
			nextCursor: rows.length > limit && last ? encodeCursor(last) : undefined,
		};
	}
}
