import type { AuthenticatedRequest } from '@n8n/db';
import { type Controller, ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { McpManagementController } from '../management.controller';
import type { McpSettingsService } from '../mcp.settings.service';
import type { McpServerApiKeyService } from '../mcp-api-key.service';

vi.mock('../mcp-api-key.service', () => ({ McpServerApiKeyService: class {} }));

describe('McpManagementController', () => {
	it('requires global permissions for each management route', () => {
		const { routes } = Container.get(ControllerRegistryMetadata).getControllerMetadata(
			McpManagementController as Controller,
		);
		expect(
			Object.fromEntries(Array.from(routes, ([name, route]) => [name, route.accessScope])),
		).toEqual({
			updateSettings: { scope: 'mcp:manage', globalOnly: true },
			getAllowedRedirectUris: { scope: 'mcp:manage', globalOnly: true },
			updateAllowedRedirectUris: { scope: 'mcp:manage', globalOnly: true },
			getApiKey: { scope: 'mcpApiKey:create', globalOnly: true },
			rotateApiKey: { scope: 'mcpApiKey:rotate', globalOnly: true },
		});
		for (const route of routes.values()) expect(route.skipAuth).not.toBe(true);
	});

	it('saves HTTPS and loopback callbacks unchanged and allows clearing the list', async () => {
		const settings = mock<McpSettingsService>();
		const controller = new McpManagementController(settings, mock());
		const uris = [
			'https://client.example.org/callback?mode=editor',
			'http://localhost:3118/callback',
			'http://127.0.0.1:9123/oauth',
			'http://[::1]/callback',
		];
		const request = mock<AuthenticatedRequest>({ body: { uris } });
		expect(await controller.updateAllowedRedirectUris(request)).toEqual({ success: true });
		expect(settings.setAllowedRedirectUris).toHaveBeenCalledWith(uris);
		settings.getAllowedRedirectUris.mockResolvedValue(uris);
		expect(await controller.getAllowedRedirectUris()).toEqual({ uris });

		await controller.updateAllowedRedirectUris(mock<AuthenticatedRequest>({ body: { uris: [] } }));
		expect(settings.setAllowedRedirectUris).toHaveBeenLastCalledWith([]);
	});

	it.each([
		{},
		{ uris: 'https://client.example.org/callback' },
		{ uris: ['invalid'] },
		{ uris: ['https://example.org', 'http://example.org'] },
		{ uris: ['ftp://localhost/callback'] },
		{ uris: ['https://example.org/callback#fragment'] },
		{ uris: ['https://user@example.org/callback'] },
		{ uris: [], other: true },
	])('rejects an invalid callback list without saving: %o', async (body) => {
		const settings = mock<McpSettingsService>();
		const controller = new McpManagementController(settings, mock());
		const request = mock<AuthenticatedRequest>({ body });
		await expect(controller.updateAllowedRedirectUris(request)).rejects.toThrow(BadRequestError);
		expect(settings.setAllowedRedirectUris).not.toHaveBeenCalled();
	});

	it.each([
		{ body: undefined, preset: undefined },
		{ body: {}, preset: undefined },
		{ body: { preset: 'read-only' }, preset: 'read-only' },
	])('issues the requested preset for the caller: $body', async ({ body, preset }) => {
		const keys = mock<McpServerApiKeyService>();
		const controller = new McpManagementController(mock(), keys);
		const request = Object.assign(mock<AuthenticatedRequest>(), { body });
		const response = mock<Response>();
		await controller.rotateApiKey(request, response);
		expect(keys.rotateApiKey).toHaveBeenCalledWith(request.user, preset);
		expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
	});

	it.each([{ preset: 'other' }, { preset: 'build', scopes: ['user:delete'] }, null])(
		'rejects invalid key options: %o',
		async (body) => {
			const keys = mock<McpServerApiKeyService>();
			const controller = new McpManagementController(mock(), keys);
			const request = Object.assign(mock<AuthenticatedRequest>(), { body });
			await expect(controller.rotateApiKey(request, mock())).rejects.toThrow(BadRequestError);
			expect(keys.rotateApiKey).not.toHaveBeenCalled();
		},
	);

	it('accepts a change to MCP access without other settings', async () => {
		const settings = mock<McpSettingsService>();
		const controller = new McpManagementController(settings, mock());
		const request = mock<AuthenticatedRequest>();
		request.body = { mcpAccessEnabled: true };

		await controller.updateSettings(request);

		expect(settings.updateSettings).toHaveBeenCalledWith({ mcpAccessEnabled: true });
	});

	it.each([
		{},
		{ mcpAccessEnabled: 'true' },
		{ skillsEnabled: true, extra: true },
		{ mcpAccessEnabled: true, autoExposeNewWorkflows: true },
	])('rejects invalid settings: %o', async (body) => {
		const settings = mock<McpSettingsService>();
		const controller = new McpManagementController(settings, mock());
		const request = mock<AuthenticatedRequest>();
		request.body = body;

		await expect(controller.updateSettings(request)).rejects.toThrow(BadRequestError);
		expect(settings.updateSettings).not.toHaveBeenCalled();
	});
});
