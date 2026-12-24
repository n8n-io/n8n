import { testDb } from '@n8n/backend-test-utils';
import { InstanceAiConfig } from '@n8n/config';
import { SettingsRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import {
	createAdminWithApiKey,
	createMemberWithApiKey,
	createOwnerWithApiKey,
} from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

const endpoint = '/settings/assistant';

// This suite does not load the agents module or its tables.
const config = Container.get(InstanceAiConfig);
config.assistantAgentEnabled = false;

const testServer = setupTestServer({ endpointGroups: ['publicApi'], modules: ['instance-ai'] });

const readStoredSettings = async () => {
	const row = await Container.get(SettingsRepository).findByKey('instanceAi.settings');
	return row ? JSON.parse(row.value) : null;
};

let owner: User;

beforeEach(async () => {
	await testDb.truncate(['User', 'Settings']);
	config.enabled = undefined;
	config.sandboxEnabled = true;
	vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', undefined);
	owner = await createOwnerWithApiKey({ scopes: ['instanceAi:manage'] });
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('Public API assistant settings', () => {
	it('saves partial updates and returns the effective admin settings', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		await agent.patch(endpoint).send({ enabled: false }).expect(200);
		const response = await agent.patch(endpoint).send({ sandboxEnabled: false }).expect(200);

		expect(response.body).toMatchObject({
			enabled: false,
			sandboxEnabled: false,
			envManaged: { enabled: false, sandboxEnabled: false },
		});
		expect(await readStoredSettings()).toMatchObject({ enabled: false, sandboxEnabled: false });
		expect((await agent.get(endpoint).expect(200)).body).toEqual(response.body);
	});

	it.each([
		{ enabled: 'false' },
		{ permissions: { unknown: 'blocked' } },
		{ permissions: { createPreference: 'require_approval' } },
		{ modelConnection: {} },
		{ sandboxProvider: 'unknown' },
		{ enabled: true, unexpected: true },
		{ enabled: true, envManaged: { enabled: false } },
	])('rejects invalid settings %j without saving changes', async (body) => {
		await testServer.publicApiAgentFor(owner).patch(endpoint).send(body).expect(400);

		expect(await readStoredSettings()).toBeNull();
	});

	it('shows the environment value and rejects the entire update if it changes that value', async () => {
		vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', 'true');
		const admin = await createAdminWithApiKey({ scopes: ['instanceAi:manage'] });
		const agent = testServer.publicApiAgentFor(admin);
		const before = await agent.get(endpoint).expect(200);
		expect(before.body).toMatchObject({
			sandboxEnabled: true,
			envManaged: { enabled: false, sandboxEnabled: true },
		});

		const response = await agent
			.patch(endpoint)
			.send({ enabled: !before.body.enabled, sandboxEnabled: false })
			.expect(422);

		expect(response.body.message).toContain('sandboxEnabled');
		expect(await readStoredSettings()).toBeNull();
		expect((await agent.get(endpoint).expect(200)).body).toEqual(before.body);
	});

	it('does not persist an environment value when the caller sends it back unchanged', async () => {
		vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', 'true');
		const response = await testServer
			.publicApiAgentFor(owner)
			.patch(endpoint)
			.send({ enabled: true, sandboxEnabled: true })
			.expect(200);

		expect(response.body).toMatchObject({
			enabled: true,
			sandboxEnabled: true,
			envManaged: { sandboxEnabled: true },
		});
		const stored = await readStoredSettings();
		expect(stored).toMatchObject({ enabled: true });
		expect(stored).not.toHaveProperty('sandboxEnabled');
	});

	it('keeps an environment sandbox provider read-only even without a connection', async () => {
		vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_PROVIDER', 'n8n-sandbox');
		const agent = testServer.publicApiAgentFor(owner);
		const response = await agent
			.patch(endpoint)
			.send({ sandboxProvider: 'daytona', sandboxEnabled: false })
			.expect(422);

		expect(response.body.message).toContain('sandboxProvider');
		expect(await readStoredSettings()).toBeNull();
	});

	describe.each([
		{ method: 'get', body: undefined },
		{ method: 'patch', body: { enabled: true } },
	] as const)('$method /settings/assistant', ({ method, body }) => {
		it('rejects an API key without instanceAi:manage', async () => {
			const admin = await createAdminWithApiKey({ scopes: ['workflow:read'] });

			await testServer.publicApiAgentFor(admin)[method](endpoint).send(body).expect(403);

			expect(await readStoredSettings()).toBeNull();
		});

		it('rejects a member even if the API key has instanceAi:manage', async () => {
			const member = await createMemberWithApiKey({ scopes: ['instanceAi:manage'] });

			await testServer.publicApiAgentFor(member)[method](endpoint).send(body).expect(403);

			expect(await readStoredSettings()).toBeNull();
		});
	});
});
