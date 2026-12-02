import type { AppResponse } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { AppsService } from '../../apps.service';
import type {
	AppDataTablePort,
	AppTemplateResourcePort,
	AppWorkflowPort,
} from '../../bindings/app-binding-ports';
import type { AppChangeService } from '../../versions/app-change.service';
import { AppTemplateInstallService } from '../app-template-install.service';

const user = mock<User>({ id: 'user-1' });
const app = mock<AppResponse>({ id: 'app-1', namespace: 'approvals-abc123' });

function setup() {
	const apps = mock<AppsService>();
	apps.createApp.mockResolvedValue(app);
	apps.getApp.mockResolvedValue(app);
	const changes = mock<AppChangeService>();
	const resources = mock<AppTemplateResourcePort>();
	resources.createDataTable.mockResolvedValue({ id: 'table-1', name: 'Approval requests' });
	let workflowCount = 0;
	resources.createWorkflow.mockImplementation(async () => ({ id: `wf-${++workflowCount}` }));
	const workflows = mock<AppWorkflowPort>();
	const dataTables = mock<AppDataTablePort>();
	const logger = mock<Logger>();
	const service = new AppTemplateInstallService(
		apps,
		changes,
		resources,
		workflows,
		dataTables,
		logger,
	);
	return { service, apps, changes, resources, workflows, dataTables, logger };
}

async function install(service: AppTemplateInstallService, dto = {}) {
	return await service.install(user, 'project-1', 'approval-portal', dto);
}

describe('AppTemplateInstallService', () => {
	describe('list', () => {
		it('summarizes each template', () => {
			const templates = setup().service.list();
			expect(templates.map(({ id }) => id)).toEqual([
				'approval-portal',
				'it-access-request',
				'support-desk',
				'client-intake',
				'employee-onboarding',
			]);
			expect(templates[0]).toEqual({
				id: 'approval-portal',
				name: 'Approval portal',
				description: expect.any(String),
				category: 'approvals',
				includes: { dataTables: 1, workflows: 2 },
				dataTableNames: ['Approval requests'],
				workflowNames: ['Approval portal: Submit request', 'Approval portal: Decide request'],
			});
			expect(templates[1].includes).toEqual({ dataTables: 2, workflows: 3 });
		});
	});

	describe('install', () => {
		it('creates the resources, the app and the first version', async () => {
			const { service, apps, changes, resources } = setup();

			await expect(install(service)).resolves.toBe(app);

			expect(resources.assertCanCreate).toHaveBeenCalledWith(user, 'project-1', {
				workflows: true,
				dataTables: true,
			});
			expect(resources.createDataTable).toHaveBeenCalledWith(
				user,
				'project-1',
				expect.objectContaining({ name: 'Approval requests' }),
			);
			expect(resources.createWorkflow).toHaveBeenCalledTimes(2);
			for (const [, , definition] of resources.createWorkflow.mock.calls) {
				expect(JSON.stringify(definition)).toContain('"value":"table-1"');
			}
			expect(apps.createApp).toHaveBeenCalledWith(
				'project-1',
				{ name: 'Approval portal', namespace: expect.stringMatching(/^approvals-[0-9a-f]{6}$/) },
				{ actor: { userId: 'user-1' } },
			);
			const [projectId, appId, files, bindings, actor] = changes.startInitial.mock.calls[0];
			expect([projectId, appId, actor]).toEqual(['project-1', 'app-1', { userId: 'user-1' }]);
			expect(files.get('src/App.vue')?.toString()).toContain('Approval portal');
			expect(files.has('package-lock.json')).toBe(true);
			expect(bindings).toEqual([
				{ key: 'requests', kind: 'dataTable', dataTableId: 'table-1', permissions: ['read'] },
				{ key: 'submitRequest', kind: 'workflow', workflowId: 'wf-1' },
				{ key: 'decideRequest', kind: 'workflow', workflowId: 'wf-2' },
			]);
		});

		it('checks that the user can bind each resource and publishes the workflows', async () => {
			const { service, workflows, dataTables } = setup();
			await install(service);
			expect(dataTables.assertCanBind).toHaveBeenCalledTimes(1);
			expect(workflows.assertCanBind).toHaveBeenCalledTimes(2);
			expect(workflows.publish.mock.calls.map(([, , binding]) => binding)).toEqual([
				{ key: 'submitRequest', kind: 'workflow', workflowId: 'wf-1' },
				{ key: 'decideRequest', kind: 'workflow', workflowId: 'wf-2' },
			]);
		});

		it('uses the name and namespace of the request', async () => {
			const { service, apps } = setup();
			await install(service, { name: 'Expenses', namespace: 'expenses' });
			expect(apps.createApp).toHaveBeenCalledWith(
				'project-1',
				{ name: 'Expenses', namespace: 'expenses' },
				{ actor: { userId: 'user-1' } },
			);
		});

		it('refuses an unknown template', async () => {
			const { service, resources } = setup();
			await expect(service.install(user, 'project-1', 'missing', {})).rejects.toThrow(
				NotFoundError,
			);
			expect(resources.assertCanCreate).not.toHaveBeenCalled();
		});

		it('creates nothing when the user cannot create the resources', async () => {
			const { service, resources, apps } = setup();
			resources.assertCanCreate.mockRejectedValue(new NotFoundError('No access'));
			await expect(install(service)).rejects.toThrow('No access');
			expect(resources.createDataTable).not.toHaveBeenCalled();
			expect(resources.createWorkflow).not.toHaveBeenCalled();
			expect(apps.createApp).not.toHaveBeenCalled();
			expect(resources.deleteDataTable).not.toHaveBeenCalled();
		});

		it('keeps the app when a workflow does not publish', async () => {
			const { service, workflows, logger } = setup();
			workflows.publish.mockRejectedValueOnce(new Error('Cannot publish'));
			await expect(install(service)).resolves.toBe(app);
			expect(workflows.publish).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not publish a workflow of an app template.',
				expect.objectContaining({ workflowId: 'wf-1', error: 'Cannot publish' }),
			);
		});
	});

	describe('a failed install', () => {
		it('removes the table and the created workflows when a workflow fails', async () => {
			const { service, resources, apps } = setup();
			resources.createWorkflow
				.mockReset()
				.mockResolvedValueOnce({ id: 'wf-1' })
				.mockRejectedValueOnce(new BadRequestError('Invalid workflow'));

			await expect(install(service)).rejects.toThrow('Invalid workflow');

			expect(resources.deleteWorkflow).toHaveBeenCalledWith(user, 'wf-1');
			expect(resources.deleteDataTable).toHaveBeenCalledWith(user, 'project-1', 'table-1');
			expect(apps.createApp).not.toHaveBeenCalled();
			expect(apps.deleteApp).not.toHaveBeenCalled();
		});

		it('removes the resources when a binding is refused', async () => {
			const { service, workflows, resources, apps } = setup();
			workflows.assertCanBind.mockRejectedValue(new BadRequestError('Cannot run from an app'));
			await expect(install(service)).rejects.toThrow('Cannot run from an app');
			expect(apps.createApp).not.toHaveBeenCalled();
			expect(resources.deleteWorkflow).toHaveBeenCalledTimes(2);
			expect(resources.deleteDataTable).toHaveBeenCalledTimes(1);
		});

		it('removes the app and the resources when the first version fails', async () => {
			const { service, changes, resources, apps } = setup();
			changes.startInitial.mockRejectedValue(new Error('Storage is full'));
			await expect(install(service)).rejects.toThrow('Storage is full');
			expect(apps.deleteApp).toHaveBeenCalledWith('project-1', 'app-1', { userId: 'user-1' });
			expect(resources.deleteWorkflow).toHaveBeenCalledTimes(2);
			expect(resources.deleteDataTable).toHaveBeenCalledTimes(1);
		});

		it('keeps the first error when a removal fails too', async () => {
			const { service, resources, logger } = setup();
			resources.createWorkflow.mockReset().mockRejectedValue(new BadRequestError('Invalid'));
			resources.deleteDataTable.mockRejectedValue(new Error('Delete failed'));
			await expect(install(service)).rejects.toThrow('Invalid');
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not remove the data table of a failed app template install.',
				expect.objectContaining({ id: 'table-1', error: 'Delete failed' }),
			);
		});

		it('tries another namespace when a derived one is taken', async () => {
			const { service, apps } = setup();
			apps.createApp.mockRejectedValueOnce(new ConflictError('Taken')).mockResolvedValueOnce(app);
			await expect(install(service)).resolves.toBe(app);
			const namespaces = apps.createApp.mock.calls.map(([, dto]) => dto.namespace);
			expect(namespaces).toHaveLength(2);
			expect(namespaces[0]).not.toBe(namespaces[1]);
		});

		it('does not change a namespace that the user chose', async () => {
			const { service, apps, resources } = setup();
			apps.createApp.mockRejectedValue(new ConflictError('Taken'));
			await expect(install(service, { namespace: 'expenses' })).rejects.toThrow(ConflictError);
			expect(apps.createApp).toHaveBeenCalledTimes(1);
			expect(resources.deleteWorkflow).toHaveBeenCalledTimes(2);
			expect(resources.deleteDataTable).toHaveBeenCalledTimes(1);
		});

		it('gives up after three derived namespaces', async () => {
			const { service, apps } = setup();
			apps.createApp.mockRejectedValue(new ConflictError('Taken'));
			await expect(install(service)).rejects.toThrow(ConflictError);
			expect(apps.createApp).toHaveBeenCalledTimes(3);
		});
	});
});
