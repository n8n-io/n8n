import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import type { WorkflowTriggerRegistrationPosition } from '@n8n/db';
import { Service } from '@n8n/di';
import type { LeaseSource, LeaseSpec, LeaseSpecPage } from '@n8n/leases';

import { workflowTriggerLeaseSpecs } from './workflow-trigger-lease-kind';

const encodeCursor = (position: WorkflowTriggerRegistrationPosition) =>
	Buffer.from(JSON.stringify([position.workflowId, position.nodeId])).toString('base64url');

const decodeCursor = (cursor: string): WorkflowTriggerRegistrationPosition => {
	const [workflowId, nodeId] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [
		string,
		string,
	];
	return { workflowId, nodeId };
};

@Service()
export class WorkflowTriggerLeaseSource implements LeaseSource {
	constructor(private readonly repository: WorkflowTriggerRegistrationRepository) {}

	async listDesired(keys: readonly string[]): Promise<LeaseSpec[]> {
		if (keys.length === 0) return [];
		const requested = new Set(keys);
		const candidates = new Set<string>();
		for (const key of keys) {
			for (let i = key.indexOf(':'); i !== -1; i = key.indexOf(':', i + 1)) {
				candidates.add(key.slice(0, i));
			}
		}
		const rows = await this.repository.findByWorkflowIds([...candidates]);
		return rows.flatMap(workflowTriggerLeaseSpecs).filter((spec) => requested.has(spec.key));
	}

	async pageDesired(cursor: string | undefined, limit: number): Promise<LeaseSpecPage> {
		const after = cursor === undefined ? undefined : decodeCursor(cursor);
		const rows = await this.repository.pageAfter(after, limit + 1);
		const page = rows.slice(0, limit);
		const last = page[page.length - 1];
		return {
			specs: page.flatMap(workflowTriggerLeaseSpecs),
			nextCursor: rows.length > limit && last ? encodeCursor(last) : undefined,
		};
	}
}
