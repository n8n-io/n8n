import { randomBytes } from 'node:crypto';

import type {
	AppBinding,
	AppResponse,
	AppTemplateSummary,
	InstallAppTemplateDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError, UnexpectedError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { AppsService } from '../apps.service';
import {
	AppDataTablePort,
	AppTemplateResourcePort,
	AppWorkflowPort,
} from '../bindings/app-binding-ports';
import { AppChangeService } from '../versions/app-change.service';
import {
	createTemplateFiles,
	listTemplateWorkflowNames,
	resolveTemplateBindings,
	resolveTemplateWorkflow,
	type AppTemplate,
} from './app-template';
import { APP_TEMPLATES, findAppTemplate } from './index';

/** Tries to find a free namespace this many times before it gives up. */
const NAMESPACE_ATTEMPTS = 3;

interface CreatedResources {
	appId?: string;
	tableIds: string[];
	workflowIds: string[];
}

/**
 * Installs an app template into a project: it creates the data tables and workflows
 * as the user, creates the app from the template files, and binds the resources.
 */
@Service()
export class AppTemplateInstallService {
	constructor(
		private readonly apps: AppsService,
		private readonly changes: AppChangeService,
		private readonly resources: AppTemplateResourcePort,
		private readonly workflows: AppWorkflowPort,
		private readonly dataTables: AppDataTablePort,
		private readonly logger: Logger,
	) {}

	list(): AppTemplateSummary[] {
		return APP_TEMPLATES.map((template) => {
			const { manifest } = template;
			return {
				id: manifest.id,
				name: manifest.name,
				description: manifest.description,
				category: manifest.category,
				includes: { dataTables: manifest.dataTables.length, workflows: manifest.workflows.length },
				dataTableNames: manifest.dataTables.map(({ name }) => name),
				workflowNames: listTemplateWorkflowNames(template),
			};
		});
	}

	async install(
		user: User,
		projectId: string,
		templateId: string,
		dto: InstallAppTemplateDto,
	): Promise<AppResponse> {
		const template = findAppTemplate(templateId);
		if (!template) throw new NotFoundError('App template not found');
		const { manifest } = template;

		await this.resources.assertCanCreate(user, projectId, {
			workflows: manifest.workflows.length > 0,
			dataTables: manifest.dataTables.length > 0,
		});

		const created: CreatedResources = { tableIds: [], workflowIds: [] };
		let app: AppResponse;
		let bindings: AppBinding[];
		try {
			({ app, bindings } = await this.create(user, projectId, template, dto, created));
		} catch (error) {
			await this.discard(user, projectId, created);
			throw error;
		}

		// A failed publish is not fatal. The bindings show a warning, and the user can publish later.
		await this.publishWorkflows(user, projectId, app.id, bindings);
		return await this.apps.getApp(projectId, app.id);
	}

	/** Creates everything that must succeed together. Every ID goes into `created` for cleanup. */
	private async create(
		user: User,
		projectId: string,
		template: AppTemplate,
		dto: InstallAppTemplateDto,
		created: CreatedResources,
	) {
		const { manifest } = template;

		const tableIds = new Map<string, string>();
		for (const { ref, name, columns } of manifest.dataTables) {
			const table = await this.resources.createDataTable(user, projectId, { name, columns });
			created.tableIds.push(table.id);
			tableIds.set(ref, table.id);
		}

		const workflowIds = new Map<string, string>();
		for (const { ref } of manifest.workflows) {
			const definition = resolveTemplateWorkflow(template, ref, tableIds);
			const workflow = await this.resources.createWorkflow(user, projectId, definition);
			created.workflowIds.push(workflow.id);
			workflowIds.set(ref, workflow.id);
		}

		const bindings = resolveTemplateBindings(manifest, tableIds, workflowIds);
		for (const binding of bindings) {
			await this.assertCanBind(user, projectId, binding);
		}

		const app = await this.createApp(user, projectId, template, dto);
		created.appId = app.id;
		await this.changes.startInitial(projectId, app.id, createTemplateFiles(template), bindings, {
			userId: user.id,
		});
		return { app, bindings };
	}

	private async createApp(
		user: User,
		projectId: string,
		{ manifest }: AppTemplate,
		dto: InstallAppTemplateDto,
	) {
		const name = dto.name ?? manifest.name;
		const actor = { userId: user.id };
		if (dto.namespace) {
			return await this.apps.createApp(projectId, { name, namespace: dto.namespace }, { actor });
		}
		for (let attempt = 1; ; attempt++) {
			const namespace = `${manifest.defaultNamespace}-${randomBytes(3).toString('hex')}`;
			try {
				return await this.apps.createApp(projectId, { name, namespace }, { actor });
			} catch (error) {
				// A derived namespace can collide. Another random suffix is free in most cases.
				if (!(error instanceof ConflictError) || attempt >= NAMESPACE_ATTEMPTS) throw error;
			}
		}
	}

	private async assertCanBind(user: User, projectId: string, binding: AppBinding) {
		switch (binding.kind) {
			case 'workflow':
				return await this.workflows.assertCanBind(user, projectId, binding);
			case 'dataTable':
				return await this.dataTables.assertCanBind(user, projectId, binding);
			case 'agent':
				throw new UnexpectedError('An app template cannot bind an agent.');
		}
	}

	private async publishWorkflows(
		user: User,
		projectId: string,
		appId: string,
		bindings: AppBinding[],
	) {
		for (const binding of bindings) {
			if (binding.kind !== 'workflow') continue;
			try {
				await this.workflows.publish(user, projectId, binding);
			} catch (error) {
				this.logger.warn('Could not publish a workflow of an app template.', {
					projectId,
					appId,
					workflowId: binding.workflowId,
					error: getErrorMessage(error),
				});
			}
		}
	}

	/** Removes what a failed install created. A failed removal is logged and does not hide the first error. */
	private async discard(user: User, projectId: string, created: CreatedResources) {
		const steps: Array<{ what: string; id: string; run: () => Promise<unknown> }> = [];
		const { appId } = created;
		if (appId) {
			steps.push({
				what: 'app',
				id: appId,
				run: async () => await this.apps.deleteApp(projectId, appId, { userId: user.id }),
			});
		}
		for (const id of created.workflowIds) {
			steps.push({
				what: 'workflow',
				id,
				run: async () => await this.resources.deleteWorkflow(user, id),
			});
		}
		for (const id of created.tableIds) {
			steps.push({
				what: 'data table',
				id,
				run: async () => await this.resources.deleteDataTable(user, projectId, id),
			});
		}
		for (const { what, id, run } of steps) {
			try {
				await run();
			} catch (error) {
				this.logger.warn(`Could not remove the ${what} of a failed app template install.`, {
					projectId,
					id,
					error: getErrorMessage(error),
				});
			}
		}
	}
}
