import type { ExecutionLedgerRow } from '@n8n/db';

export const ledgerRow = (overrides: Partial<ExecutionLedgerRow> = {}): ExecutionLedgerRow => ({
	id: '1',
	executionId: '1',
	occurredAt: new Date('2026-01-02T03:59:59.999Z'),
	entityType: 'workflow',
	entityName: 'Original name',
	entityId: 'workflow',
	projectId: 'project',
	mode: 'trigger',
	source: 'none',
	event: 'ended',
	outcome: 'success',
	blockedBy: 'none',
	runtimeMs: 0,
	timeSavedMin: 0,
	origin: 'v1',
	eventId: 'event',
	...overrides,
});
