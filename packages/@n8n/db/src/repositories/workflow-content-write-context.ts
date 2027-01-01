import { AsyncLocalStorage } from 'node:async_hooks';

import type { WorkflowEntity } from '../entities';

type WorkflowContentWriteCapability = { available: boolean } | { inserts: Set<WorkflowEntity> };

const workflowContentWriteContext = new AsyncLocalStorage<WorkflowContentWriteCapability>();

export const runWorkflowContentWrite = async <T>(
	write: () => Promise<T>,
	inserts?: WorkflowEntity[],
): Promise<T> =>
	await workflowContentWriteContext.run(
		inserts ? { inserts: new Set(inserts) } : { available: true },
		write,
	);

export const consumeWorkflowContentWrite = (insert?: WorkflowEntity) => {
	const capability = workflowContentWriteContext.getStore();
	if (!capability) return false;
	// TypeORM sends one insert event for each entity in a multi-row statement.
	if ('inserts' in capability) return insert !== undefined && capability.inserts.delete(insert);
	if (!capability.available) return false;
	capability.available = false;
	return true;
};
