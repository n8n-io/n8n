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

/** Lazy, so the data-table module loads only when it is active. */
async function dataTableService() {
	const { DataTableService } = await import('@n8n/backend-module-data-table');
	return Container.get(DataTableService);
}

/** Creates the workflows and data tables of an app template. Every call acts as the user. */
@Service()
export class AppTemplateResourceAdapter extends AppTemplateResourcePort {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly projectService: ProjectService,
		private readonly workflowCreation: WorkflowCreationService,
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
		const project = await this.projectService.getProjectWithScope(user, projectId, scopes);
		if (!project) {
			throw new NotFoundError(
				'You cannot create the resources of this template in the project. Choose another project.',
			);
		}
	}

	async createDataTable(user: User, projectId: string, table: AppTemplateDataTable) {
		await this.assertCanCreate(user, projectId, { workflows: false, dataTables: true });
		const service = await dataTableService();
		const created = await service.createDataTable(projectId, table);
		return { id: created.id };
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
}
