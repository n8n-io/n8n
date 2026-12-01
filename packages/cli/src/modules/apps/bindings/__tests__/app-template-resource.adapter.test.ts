import type { ModuleRegistry } from '@n8n/backend-common';
import { DataTableService } from '@n8n/backend-module-data-table';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowCreationService } from '@/workflows/workflow-creation.service';

import { AppTemplateResourceAdapter } from '../app-template-resource.adapter';

const user = mock<User>();

function setup({ active = true } = {}) {
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(active);
	const projectService = mock<ProjectService>();
	const workflowCreation = mock<WorkflowCreationService>();
	const dataTables = mock<DataTableService>();
	Container.set(DataTableService, dataTables);
	return {
		adapter: new AppTemplateResourceAdapter(moduleRegistry, projectService, workflowCreation),
		projectService,
		workflowCreation,
		dataTables,
	};
}

describe('AppTemplateResourceAdapter', () => {
	afterEach(() => Container.reset());

	describe('assertCanCreate', () => {
		it('asks for the scope of each resource kind', async () => {
			const { adapter, projectService } = setup();
			projectService.getProjectWithScope.mockResolvedValue(mock<Project>());
			await adapter.assertCanCreate(user, 'project-1', { workflows: true, dataTables: true });
			expect(projectService.getProjectWithScope).toHaveBeenCalledWith(user, 'project-1', [
				'workflow:create',
				'dataTable:create',
			]);
		});

		it('refuses a user without the scopes', async () => {
			const { adapter, projectService } = setup();
			projectService.getProjectWithScope.mockResolvedValue(null);
			await expect(
				adapter.assertCanCreate(user, 'project-1', { workflows: true, dataTables: false }),
			).rejects.toThrow(NotFoundError);
		});

		it('refuses data tables when the module is off', async () => {
			const { adapter } = setup({ active: false });
			await expect(
				adapter.assertCanCreate(user, 'project-1', { workflows: false, dataTables: true }),
			).rejects.toThrow(BadRequestError);
		});
	});

	describe('createDataTable', () => {
		it('checks the scope and creates the table in the project', async () => {
			const { adapter, projectService, dataTables } = setup();
			projectService.getProjectWithScope.mockResolvedValue(mock<Project>());
			dataTables.createDataTable.mockResolvedValue({ id: 'table-1' } as never);
			const table = { name: 'Requests', columns: [{ name: 'title', type: 'string' as const }] };
			await expect(adapter.createDataTable(user, 'project-1', table)).resolves.toEqual({
				id: 'table-1',
			});
			expect(dataTables.createDataTable).toHaveBeenCalledWith('project-1', table);
		});

		it('does not create a table without the scope', async () => {
			const { adapter, projectService, dataTables } = setup();
			projectService.getProjectWithScope.mockResolvedValue(null);
			await expect(
				adapter.createDataTable(user, 'project-1', { name: 'Requests', columns: [] }),
			).rejects.toThrow(NotFoundError);
			expect(dataTables.createDataTable).not.toHaveBeenCalled();
		});
	});

	describe('createWorkflow', () => {
		it('creates an unpublished workflow in the project', async () => {
			const { adapter, workflowCreation } = setup();
			workflowCreation.createWorkflow.mockResolvedValue({ id: 'wf-1' } as never);
			await expect(
				adapter.createWorkflow(user, 'project-1', { name: 'Submit', nodes: [], connections: {} }),
			).resolves.toEqual({ id: 'wf-1' });
			const [calledUser, entity, options] = workflowCreation.createWorkflow.mock.calls[0];
			expect(calledUser).toBe(user);
			expect(entity.name).toBe('Submit');
			expect(options).toEqual({ projectId: 'project-1' });
		});
	});
});
