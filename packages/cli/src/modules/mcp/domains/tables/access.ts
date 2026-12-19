import { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';

import { type Call, OperationError } from '../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

export const enabled = () => Container.get(ModuleRegistry).isActive('data-table');

export async function openTable(call: Call, dataTableId: string, mode: 'read' | 'create') {
	call.signal.throwIfAborted();
	const unavailable = new OperationError('Data table not available.');
	if (!enabled() || !call.scopes.includes(`dataTableRow:${mode}`)) throw unavailable;

	const { DataTableService, DataTableNotFoundError } = await import(
		'@n8n/backend-module-data-table'
	);
	const service = Container.get(DataTableService);
	const projectId = await service.getProjectIdForDataTable(dataTableId).catch((error: unknown) => {
		if (error instanceof DataTableNotFoundError) throw unavailable;
		throw error;
	});
	const scope = mode === 'read' ? 'dataTable:readRow' : 'dataTable:writeRow';
	if (!(await userHasScopes(call.user, [scope], false, { projectId }))) throw unavailable;
	return { service, projectId };
}
