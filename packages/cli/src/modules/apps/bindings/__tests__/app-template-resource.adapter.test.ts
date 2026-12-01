import type { ModuleRegistry } from '@n8n/backend-common';
import { DataTableNameConflictError, DataTableService } from '@n8n/backend-module-data-table';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import { AppTemplateResourceAdapter } from '../app-template-resource.adapter';

const user = mock<User>();
const table = { name: 'Requests', columns: [{ name: 'title', type: 'string' as const }] };

function setup({ active = true } = {}) {
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(active);
	const projectService = mock<ProjectService>();
	projectService.getProjectWithScope.mockResolvedValue(mock<Project>());
	const workflowCreation = mock<WorkflowCreationService>();
	const workflowService = mock<WorkflowService>();
	const dataTables = mock<DataTableService>();
	Container.set(DataTableService, dataTables);
	return {
		adapter: new AppTemplateResourceAdapter(
			moduleRegistry,
			projectService,
			workflowCreation,
			workflowService,
		),
		projectService,
		workflowCreation,
		workflowService,
		dataTables,
	};
}

describe('AppTemplateResourceAdapter', () => {
	afterEach(() => Container.reset());

	describe('assertCanCreate', () => {
		it('asks for the scope of each resource kind', async () => {
			const { adapter, projectService } = setup();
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
			const { adapter, dataTables } = setup();
			dataTables.createDataTable.mockResolvedValue({ id: 'table-1' } as never);
			await expect(adapter.createDataTable(user, 'project-1', table)).resolves.toEqual({
				id: 'table-1',
				name: 'Requests',
			});
			expect(dataTables.createDataTable).toHaveBeenCalledWith('project-1', table);
		});

		it('does not create a table without the scope', async () => {
			const { adapter, projectService, dataTables } = setup();
			projectService.getProjectWithScope.mockResolvedValue(null);
			await expect(adapter.createDataTable(user, 'project-1', table)).rejects.toThrow(
				NotFoundError,
			);
			expect(dataTables.createDataTable).not.toHaveBeenCalled();
		});

		it('adds a number to the name when the name is taken', async () => {
			const { adapter, dataTables } = setup();
			dataTables.createDataTable
				.mockRejectedValueOnce(new DataTableNameConflictError('Requests'))
				.mockRejectedValueOnce(new DataTableNameConflictError('Requests 2'))
				.mockResolvedValueOnce({ id: 'table-3' } as never);
			await expect(adapter.createDataTable(user, 'project-1', table)).resolves.toEqual({
				id: 'table-3',
				name: 'Requests 3',
			});
			expect(dataTables.createDataTable).toHaveBeenLastCalledWith('project-1', {
				...table,
				name: 'Requests 3',
			});
		});

		it('passes on an error that is not a name conflict', async () => {
			const { adapter, dataTables } = setup();
			dataTables.createDataTable.mockRejectedValue(new Error('Database is down'));
			await expect(adapter.createDataTable(user, 'project-1', table)).rejects.toThrow(
				'Database is down',
			);
			expect(dataTables.createDataTable).toHaveBeenCalledTimes(1);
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

	describe('deleting', () => {
		it('deletes a table after it checks the delete scope', async () => {
			const { adapter, projectService, dataTables } = setup();
			await adapter.deleteDataTable(user, 'project-1', 'table-1');
			expect(projectService.getProjectWithScope).toHaveBeenCalledWith(user, 'project-1', [
				'dataTable:delete',
			]);
			expect(dataTables.deleteDataTable).toHaveBeenCalledWith('table-1', 'project-1');
		});

		it('does not delete a table without the scope', async () => {
			const { adapter, projectService, dataTables } = setup();
			projectService.getProjectWithScope.mockResolvedValue(null);
			await expect(adapter.deleteDataTable(user, 'project-1', 'table-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(dataTables.deleteDataTable).not.toHaveBeenCalled();
		});

		it('deletes a workflow without the archive step', async () => {
			const { adapter, workflowService } = setup();
			await adapter.deleteWorkflow(user, 'wf-1');
			expect(workflowService.delete).toHaveBeenCalledWith(user, 'wf-1', true);
		});
	});
});
