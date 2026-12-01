import {
	AppTemplateResourcePort,
	type AppTemplateDataTable,
	type AppTemplateWorkflow,
} from '@n8n/backend-module-apps';
import { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';

import { ProjectService } from '@/services/project.service.ee';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { createWorkflowEntityFromPayload } from '@/workflows/workflow-entity-mapper';
import { WorkflowService } from '@/workflows/workflow.service';

/** How many numbered names to try when a table name is taken. */
const MAX_NAME_ATTEMPTS = 50;

/** Lazy, so the data-table module loads only when it is active. */
async function dataTableModule() {
	const { DataTableService, DataTableNameConflictError } = await import(
		'@n8n/backend-module-data-table'
	);
	return { service: Container.get(DataTableService), DataTableNameConflictError };
}

/** Creates the workflows and data tables of an app template. Every call acts as the user. */
@Service()
export class AppTemplateResourceAdapter extends AppTemplateResourcePort {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly projectService: ProjectService,
		private readonly workflowCreation: WorkflowCreationService,
		private readonly workflowService: WorkflowService,
	) {
		super();
	}

	async assertCanCreate(
		user: User,
		projectId: string,
		kinds: { workflows: boolean; dataTables: boolean },
	) {
		if (kinds.dataTables && !this.moduleRegistry.isActive('data-table')) {
			throw new BadRequestError('Data tables are not enabled on this instance.');
		}
		const scopes: Scope[] = [
			...(kinds.workflows ? (['workflow:create'] as const) : []),
			...(kinds.dataTables ? (['dataTable:create'] as const) : []),
		];
		if (scopes.length === 0) return;
		await this.assertScopes(user, projectId, scopes);
	}

	async createDataTable(user: User, projectId: string, table: AppTemplateDataTable) {
		await this.assertCanCreate(user, projectId, { workflows: false, dataTables: true });
		const { service, DataTableNameConflictError } = await dataTableModule();
		for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
			const name = attempt === 1 ? table.name : `${table.name} ${attempt}`;
			try {
				const created = await service.createDataTable(projectId, { ...table, name });
				return { id: created.id, name };
			} catch (error) {
				if (!(error instanceof DataTableNameConflictError)) throw error;
			}
		}
		throw new BadRequestError(
			`The project has too many data tables named "${table.name}". Rename or delete some of them.`,
		);
	}

	async createWorkflow(user: User, projectId: string, workflow: AppTemplateWorkflow) {
		// The creation service checks `workflow:create` in the project.
		const created = await this.workflowCreation.createWorkflow(
			user,
			createWorkflowEntityFromPayload(workflow),
			{ projectId },
		);
		return { id: created.id };
	}

	async deleteDataTable(user: User, projectId: string, dataTableId: string) {
		await this.assertScopes(user, projectId, ['dataTable:delete']);
		const { service } = await dataTableModule();
		await service.deleteDataTable(dataTableId, projectId);
	}

	async deleteWorkflow(user: User, workflowId: string) {
		// `force` skips the archive step. The service checks `workflow:delete` and refuses a published workflow.
		await this.workflowService.delete(user, workflowId, true);
	}

	private async assertScopes(user: User, projectId: string, scopes: Scope[]) {
		const project = await this.projectService.getProjectWithScope(user, projectId, scopes);
		if (!project) {
			throw new NotFoundError(
				'You cannot create the resources of this template in the project. Choose another project.',
			);
		}
	}
}
