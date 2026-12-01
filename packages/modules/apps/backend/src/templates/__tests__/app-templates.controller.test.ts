import type { AppResponse, AppTemplateSummary } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AppsConfig } from '../../apps.config';
import type { AppTemplateInstallService } from '../app-template-install.service';
import { AppTemplatesController } from '../app-templates.controller';

describe('AppTemplatesController route scopes', () => {
	const routes = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		AppTemplatesController as never,
	).routes;

	it('registers the list and install routes', () => {
		expect([...routes.keys()].sort()).toEqual(['install', 'list']);
	});

	it.each([...routes])('%s needs the permission to create apps in the project', (_name, route) => {
		expect(route.skipAuth).not.toBe(true);
		expect(route.accessScope).toEqual({ scope: 'app:create', globalOnly: false });
	});
});

describe('AppTemplatesController', () => {
	const summary = mock<AppTemplateSummary>({ id: 'approval-portal' });
	const app = mock<AppResponse>({ id: 'app-1' });
	const req = mock<AuthenticatedRequest<{ projectId: string; templateId: string }>>({
		user: { id: 'user-1' },
		params: { projectId: 'project-1', templateId: 'approval-portal' },
	});

	function setup(templatesEnabled: boolean) {
		const installer = mock<AppTemplateInstallService>();
		installer.list.mockReturnValue([summary]);
		installer.install.mockResolvedValue(app);
		const config = Object.assign(new AppsConfig(), { templatesEnabled });
		return { installer, controller: new AppTemplatesController(installer, config) };
	}

	it('lists the templates', () => {
		const { controller } = setup(true);
		expect(controller.list()).toEqual({ data: [summary], count: 1 });
	});

	it('installs a template as the signed-in user', async () => {
		const { controller, installer } = setup(true);
		const dto = { name: 'Expenses' };
		await expect(controller.install(req, mock<Response>(), dto)).resolves.toBe(app);
		expect(installer.install).toHaveBeenCalledWith(req.user, 'project-1', 'approval-portal', dto);
	});

	it('answers as if the routes do not exist when the feature is off', async () => {
		const { controller, installer } = setup(false);
		expect(() => controller.list()).toThrow(NotFoundError);
		await expect(controller.install(req, mock<Response>(), {})).rejects.toThrow(NotFoundError);
		expect(installer.list).not.toHaveBeenCalled();
		expect(installer.install).not.toHaveBeenCalled();
	});
});
