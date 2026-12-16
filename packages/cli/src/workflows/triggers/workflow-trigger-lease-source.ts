import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import type { WorkflowTriggerRegistrationPosition } from '@n8n/db';
import { Service } from '@n8n/di';
import type { LeaseSource, LeaseSpec, LeaseSpecPage } from '@n8n/leases';

import {
	type WORKFLOW_TRIGGER_LEASE_KIND,
	type WorkflowTriggerLeaseKey,
	workflowTriggerLeaseSpec,
} from './workflow-trigger-lease-kind';

type Kind = typeof WORKFLOW_TRIGGER_LEASE_KIND;

const encodeCursor = (position: WorkflowTriggerRegistrationPosition) =>
	JSON.stringify([position.workflowId, position.nodeId]);

const decodeCursor = (cursor: string): WorkflowTriggerRegistrationPosition => {
	const [workflowId, nodeId] = JSON.parse(cursor) as [string, string];
	return { workflowId, nodeId };
};

@Service()
export class WorkflowTriggerLeaseSource implements LeaseSource<Kind> {
	constructor(private readonly registrationRepository: WorkflowTriggerRegistrationRepository) {}

	async listDesired(keys: readonly WorkflowTriggerLeaseKey[]): Promise<Array<LeaseSpec<Kind>>> {
		if (keys.length === 0) return [];
		const rows = await this.registrationRepository.findByPositions(keys);
		return rows.map(workflowTriggerLeaseSpec);
	}

	async pageDesired(cursor: string | undefined, limit: number): Promise<LeaseSpecPage<Kind>> {
		const after = cursor === undefined ? undefined : decodeCursor(cursor);
		// The extra row shows whether another page follows.
		const rows = await this.registrationRepository.pageAfter(after, limit + 1);
		const page = rows.slice(0, limit);
		const last = page[page.length - 1];
		return {
			specs: page.map(workflowTriggerLeaseSpec),
			nextCursor: rows.length > limit && last ? encodeCursor(last) : undefined,
		};
	}
}
