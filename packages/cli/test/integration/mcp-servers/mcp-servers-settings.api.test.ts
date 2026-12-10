import {
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	type ZodClass,
} from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { CustomMcpServersGate } from '@n8n/backend-module-mcp-servers';
import {
	clearMcpServerTables,
	createMcpServer,
	findMcpServer,
	initMcpServersSettings,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient, Publisher } from '@n8n/backend-services';
import { createTeamProject, mockInstance } from '@n8n/backend-test-utils';
import { SettingsRepository, type Project, type User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';
import type { MockInstance } from 'vitest';

import { createAdmin, createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { mcpServersEndpoints } from '@test-integration/endpoint-groups/mcp-servers';
import { moduleSettingsEndpoints } from '@test-integration/endpoint-groups/module-settings';

describe('Custom MCP servers admin switch', () => {
	const publisher = mockInstance(Publisher);
	const server = utils.setupTestServer({
		endpointGroups: [mcpServersEndpoints, moduleSettingsEndpoints],
		modules: ['mcp-servers'],
	});

	let ownerUser: User;
	let owner: SuperAgentTest;
	let admin: SuperAgentTest;
	let member: SuperAgentTest;
	let project: Project;

	function setFlag(on: boolean) {
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
			async (flag) =>
				on && flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
		);
	}

	beforeAll(async () => {
		ownerUser = await createOwner();
		owner = server.authAgentFor(ownerUser);
		admin = server.authAgentFor(await createAdmin());
		member = server.authAgentFor(await createMember());
		project = await createTeamProject('Marketing', ownerUser);
	});

	beforeEach(async () => {
		await clearMcpServerTables();
		setFlag(true);
		await owner.put('/mcp-servers/settings').send({ enabled: true }).expect(200);
		publisher.publishCommand.mockClear();
	});

	const ENABLED_KEY = 'mcpServers.enabled';

	async function findSavedValue() {
		return (await Container.get(SettingsRepository).findByKey(ENABLED_KEY))?.value;
	}

	let planSpy: MockInstance<LicenseState['isEnterprisePlan']> | undefined;

	async function restartWithPlan(enterprise: boolean) {
		await Container.get(SettingsRepository).delete({ key: ENABLED_KEY });
		planSpy = vi.spyOn(Container.get(LicenseState), 'isEnterprisePlan').mockReturnValue(enterprise);
		const enabled = await initMcpServersSettings();
		await Container.get(ModuleRegistry).refreshModuleSettings('mcp-servers');
		return enabled;
	}

	afterEach(() => {
		planSpy?.mockRestore();
		planSpy = undefined;
	});

	it('defaults to enabled and exposes the setting in module-settings', async () => {
		expect(await restartWithPlan(false)).toBe(true);
		expect(await findSavedValue()).toBeUndefined();

		const settingsResponse = await owner.get('/mcp-servers/settings').expect(200);
		expect(settingsResponse.body.data).toEqual({ enabled: true });

		const moduleSettingsResponse = await owner.get('/module-settings').expect(200);
		expect(moduleSettingsResponse.body.data['mcp-servers']).toEqual({ enabled: true });
	});

	describe('at startup with no saved value', () => {
		it('saves the switch as on for an Enterprise instance with an active server', async () => {
			await createMcpServer({ projectId: project.id, name: 'Sales tools', slug: 'sales-tools' });

			expect(await restartWithPlan(true)).toBe(true);
			expect(await findSavedValue()).toBe('true');
		});

		it('saves nothing and stays off for an Enterprise instance with only a deleted server', async () => {
			await createMcpServer({
				projectId: project.id,
				name: 'Old tools',
				slug: 'old-tools',
				deletedAt: new Date(),
			});

			expect(await restartWithPlan(true)).toBe(false);
			expect(await findSavedValue()).toBeUndefined();
		});

		it('saves nothing and stays on for a non-Enterprise instance', async () => {
			await createMcpServer({ projectId: project.id, name: 'Sales tools', slug: 'sales-tools' });

			expect(await restartWithPlan(false)).toBe(true);
			expect(await findSavedValue()).toBeUndefined();
		});
	});

	it('lets an owner or admin turn the feature off, hides all surfaces, and keeps saved servers', async () => {
		const serverId = uuidv7();
		await createMcpServer({
			id: serverId,
			projectId: project.id,
			name: 'Sales tools',
			slug: 'sales-tools',
		});

		await owner.get('/mcp-servers').expect(200);
		await owner.get(`/projects/${project.id}/mcp-servers`).expect(200);
		await owner.get('/mcp-servers/share/sales-tools').expect(200);
		await server.authlessAgent.get('/mcp-servers/share/sales-tools/public').expect(200);

		const updateResponse = await admin
			.put('/mcp-servers/settings')
			.send({ enabled: false })
			.expect(200);

		expect(updateResponse.body.data).toEqual({ enabled: false });
		expect(Container.get(ModuleRegistry).settings.get('mcp-servers')).toEqual({ enabled: false });
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'reload-mcp-servers-settings',
		});
		expect((await Container.get(SettingsRepository).findByKey('mcpServers.enabled'))?.value).toBe(
			'false',
		);

		// Settings route stays reachable so an admin can turn the feature back on.
		const afterDisable = await owner.get('/mcp-servers/settings').expect(200);
		expect(afterDisable.body.data).toEqual({ enabled: false });

		// Builder, share, and runtime routes return 404 while off.
		await owner.get('/mcp-servers').expect(404);
		await owner.get(`/projects/${project.id}/mcp-servers`).expect(404);
		await owner.get('/mcp-servers/share/sales-tools').expect(404);
		await server.authlessAgent.get('/mcp-servers/share/sales-tools/public').expect(404);
		await server.restlessAgent.post('/mcp-servers/sales-tools').send({}).expect(404);

		// Saved server row stays intact in the database.
		expect(await findMcpServer(serverId)).not.toBeNull();

		// Turning the switch back on restores access immediately.
		await owner.put('/mcp-servers/settings').send({ enabled: true }).expect(200);

		await owner.get('/mcp-servers').expect(200);
		await owner.get(`/projects/${project.id}/mcp-servers`).expect(200);
		await owner.get('/mcp-servers/share/sales-tools').expect(200);
	});

	describe('with the switch off', () => {
		// Every route of the module controllers, except the settings routes that turn it back on
		// and the CORS preflight, which answers without reading the server.
		function moduleRoutes() {
			const registry = Container.get(ControllerRegistryMetadata);
			return [...registry.controllerClasses]
				.filter(({ name }) => /^McpServers?\w*Controller$/.test(name))
				.filter(({ name }) => name !== 'McpServersSettingsController')
				.flatMap((controllerClass) => {
					const { basePath, registerOnRootPath, routes } =
						registry.getControllerMetadata(controllerClass);
					return [...routes.entries()]
						.filter(([, route]) => route.method !== 'options')
						.map(([handlerName, route]) => {
							const argTypes = (Reflect.getMetadata(
								'design:paramtypes',
								controllerClass.prototype as object,
								handlerName,
							) ?? []) as unknown[];
							const dtoClasses = route.args
								.map((arg, index) =>
									arg?.type === 'body' || arg?.type === 'query' ? argTypes[index] : undefined,
								)
								.filter((type): type is ZodClass => !!type && 'safeParse' in (type as object));
							return {
								name: `${controllerClass.name}.${String(handlerName)}`,
								method: route.method,
								path: `${basePath}${route.path}`.replace(/\/$/, ''),
								rootLevel: registerOnRootPath,
								dtoClasses,
							};
						});
				});
		}

		it('returns 404 from every route of the module', async () => {
			const serverId = uuidv7();
			await createMcpServer({
				id: serverId,
				projectId: project.id,
				name: 'Sales tools',
				slug: 'sales-tools',
			});
			await owner.put('/mcp-servers/settings').send({ enabled: false }).expect(200);

			const routes = moduleRoutes();
			expect(routes.length).toBeGreaterThan(20);

			// The DTO check runs before the handler. Let every payload pass it, so each request
			// reaches the handler and only the gate can answer 404.
			const dtoSpies = [...new Set(routes.flatMap(({ dtoClasses }) => dtoClasses))].map((dto) =>
				vi.spyOn(dto, 'safeParse').mockReturnValue({ success: true, data: {} } as never),
			);
			expect(dtoSpies.length).toBeGreaterThan(10);

			const params: Record<string, string> = {
				projectId: project.id,
				serverId,
				slug: 'sales-tools',
				toolId: uuidv7(),
				userId: ownerUser.id,
			};
			// A service can also answer 404, so the gate itself must say no to each request.
			const gateSpy = vi.spyOn(Container.get(CustomMcpServersGate), 'isEnabled');
			const open: string[] = [];
			for (const route of routes) {
				gateSpy.mockClear();
				const path = route.path.replace(/:(\w+)/g, (_, name: string) => params[name]);
				const agent = route.rootLevel ? server.restlessAgent : owner;
				const response = await agent[route.method](path).send({});
				const answers = await Promise.all(
					gateSpy.mock.results.map(async ({ value }) => await (value as Promise<boolean>)),
				);
				if (response.status !== 404 || !answers.includes(false)) {
					open.push(`${route.name} ${response.status}`);
				}
			}
			gateSpy.mockRestore();
			dtoSpies.forEach((spy) => spy.mockRestore());

			expect(open).toEqual([]);
		});
	});

	it('requires an authenticated admin and a boolean payload', async () => {
		await server.authlessAgent.get('/mcp-servers/settings').expect(401);
		await server.authlessAgent.put('/mcp-servers/settings').send({ enabled: false }).expect(401);
		await member.get('/mcp-servers/settings').expect(403);
		await member.put('/mcp-servers/settings').send({ enabled: false }).expect(403);
		await admin.put('/mcp-servers/settings').send({ enabled: 'false' }).expect(400);
		await admin.put('/mcp-servers/settings').send({ enabled: false, extra: true }).expect(400);
	});

	it('returns 404 when the rollout PostHog flag is off', async () => {
		setFlag(false);

		await owner.get('/mcp-servers/settings').expect(404);
		await owner.put('/mcp-servers/settings').send({ enabled: false }).expect(404);
	});
});
