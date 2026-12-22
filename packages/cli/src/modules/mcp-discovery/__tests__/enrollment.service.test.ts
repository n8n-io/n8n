// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import type { GlobalConfig } from '@n8n/config';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import { ProtectedResourceRegistry, type ProtectedResource } from '@n8n/backend-services/auth';
import type { ApiKey, ApiKeyRepository, Settings, SettingsRepository, User, Role } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { UserConsentRepository } from '@/modules/oauth-server/database/repositories/oauth-user-consent.repository';
import type { UserConsent } from '@/modules/oauth-server/database/entities/oauth-user-consent.entity';

import type { McpDiscoveryActivityEvents } from '../activity-events.service';
import { discoveryUserKey } from '../activity.service';
import { McpDiscoveryEnrollmentService } from '../enrollment.service';

vi.mock('@n8n/db', () => ({ SettingsRepository: class {}, ApiKeyRepository: class {} }));
vi.mock('@n8n/config', () => ({ GlobalConfig: class {} }));

vi.mock('@/modules/oauth-server/database/repositories/oauth-user-consent.repository', () => ({
	UserConsentRepository: class {},
}));

describe('MCP discovery enrollment', () => {
	const settings = mock<SettingsRepository>();
	const config = mock<GlobalConfig>({
		deployment: { type: 'cloud' },
		endpoints: { mcpBuilderEnabled: true },
	});
	const resources = new ProtectedResourceRegistry(mock());
	const available = vi.fn<() => Promise<boolean>>();
	const writeAccess = new InstanceWriteAccessService();
	const consents = mock<UserConsentRepository>();
	const apiKeys = mock<ApiKeyRepository>();
	const activityEvents = mock<McpDiscoveryActivityEvents>();
	const rows = new Map<string, string>();
	let service: McpDiscoveryEnrollmentService;
	const start = Date.UTC(2026, 9, 2, 12);

	const owner = (id: string) => mock<User>({ id, role: mock<Role>({ slug: 'global:owner' }) });
	const visit = async (id: string) =>
		await service.visit(owner(id), { pickedClaude: true, isTrial: true });

	beforeEach(() => {
		vi.resetAllMocks();
		config.deployment.type = 'cloud';
		config.endpoints.mcpBuilderEnabled = true;
		available.mockResolvedValue(true);
		resources.register(mock<ProtectedResource>({ id: 'instance-mcp', isAvailable: available }));
		writeAccess.setReadOnly(false);
		vi.useFakeTimers();
		vi.setSystemTime(start);
		rows.clear();
		for (const userId of ['owner', 'first', 'second', 'builder', 'other']) {
			rows.set(discoveryUserKey(userId, 'firstLoginAt'), String(start));
		}
		settings.claimKey.mockImplementation(async (key, value) => {
			if (rows.has(key) && rows.get(key) !== '') return false;
			rows.set(key, value);
			return true;
		});
		settings.findByKey.mockImplementation(async (key) => {
			const value = rows.get(key);
			return value === undefined ? null : mock<Settings>({ key, value });
		});
		settings.findByKeys.mockImplementation(async (keys) =>
			keys
				.filter((key) => rows.has(key))
				.map((key) => mock<Settings>({ key, value: rows.get(key) })),
		);
		consents.findConnectedClients.mockResolvedValue({ rows: [], total: 0 });
		consents.find.mockResolvedValue([]);
		apiKeys.find.mockResolvedValue([]);
		service = new McpDiscoveryEnrollmentService(
			settings,
			config,
			consents,
			apiKeys,
			activityEvents,
			resources,
			writeAccess,
		);
	});

	afterEach(() => vi.useRealTimers());

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	it('enrolls a trial owner in V2 without login, survey, or Assistant checks', async () => {
		rows.set(discoveryUserKey('new', 'assistantMutationAt'), String(start - 1000));
		const result = await service.visitV2(owner('new'), { isTrial: true });
		expect(result).toEqual({
			status: 'assigned',
			eligibleAt: start,
			hasConnectedClient: false,
			canUsePrompt: false,
			hasUsedMcp: false,
		});
		vi.setSystemTime(start + 1000);
		expect(await service.visitV2(owner('new'))).toEqual(result);
		expect(rows.has(discoveryUserKey('new', 'eligibleAt'))).toBe(false);
	});

	it.each([
		['default', 'global:owner', true, 'inactive'],
		['cloud', 'global:member', true, 'inactive'],
		['cloud', 'global:admin', true, 'inactive'],
		['cloud', 'global:owner', undefined, 'unknown'],
		['cloud', 'global:owner', false, 'excluded'],
	] as const)(
		'keeps V1 eligibility separate for %s %s with trial=%s',
		async (deployment, slug, isTrial, status) => {
			config.deployment.type = deployment;
			rows.set(discoveryUserKey('owner', 'eligibleAt'), String(start));
			const user = mock<User>({ id: 'owner', role: mock<Role>({ slug }) });
			expect(await service.visitV2(user, { isTrial })).toEqual({ status });
			expect(rows.has(discoveryUserKey('owner', 'v2.eligibleAt'))).toBe(false);
		},
	);

	it('keeps V2 eligible when a pending workflow write completes for this owner', async () => {
		rows.set(discoveryUserKey('other', 'claudeMcpUsedAt'), String(start));
		expect(await service.visitV2(owner('owner'), { isTrial: true })).toMatchObject({
			hasUsedMcp: false,
		});
		activityEvents.flush.mockImplementationOnce(async () => {
			rows.set(discoveryUserKey('owner', 'claudeMcpUsedAt'), String(start + 1000));
		});
		expect(await service.visitV2(owner('owner'), { isTrial: false })).toMatchObject({
			status: 'assigned',
			eligibleAt: start,
			hasUsedMcp: true,
		});
	});

	it('requires a successful handshake for the current OAuth grant even after reconsent', async () => {
		const visitV2 = async () => await service.visitV2(owner('owner'), { isTrial: true });
		const grant = mock<UserConsent>({ clientId: 'cursor', grantedAt: start });
		consents.find.mockResolvedValue([grant]);
		const disconnected = { hasConnectedClient: false, canUsePrompt: false };
		rows.set(
			discoveryUserKey('other', 'v2.oauth.cursor'),
			JSON.stringify({ connectedAt: start, canUsePrompt: true }),
		);
		expect(await visitV2()).toMatchObject(disconnected);
		rows.set(
			discoveryUserKey('owner', 'v2.oauth.cursor'),
			JSON.stringify({ connectedAt: start, canUsePrompt: true }),
		);
		expect(await visitV2()).toMatchObject({ hasConnectedClient: true, canUsePrompt: true });
		consents.find.mockResolvedValue([]);
		expect(await visitV2()).toMatchObject(disconnected);
		grant.grantedAt = start + 1;
		consents.find.mockResolvedValue([grant]);
		expect(await visitV2()).toMatchObject(disconnected);
	});

	it('requires a new handshake when an MCP key rotates and hides the prompt on disabled instances', async () => {
		const visitV2 = async () => await service.visitV2(owner('owner'), { isTrial: true });
		const disconnected = { hasConnectedClient: false, canUsePrompt: false };
		apiKeys.find.mockResolvedValue([mock<ApiKey>({ id: 'old-key' })]);
		expect(await visitV2()).toMatchObject(disconnected);
		rows.set(
			discoveryUserKey('owner', 'v2.api_key.old-key'),
			JSON.stringify({ connectedAt: start, canUsePrompt: true }),
		);
		expect(await visitV2()).toMatchObject({ hasConnectedClient: true, canUsePrompt: true });
		available.mockResolvedValueOnce(false);
		expect(await visitV2()).toMatchObject(disconnected);
		apiKeys.find.mockResolvedValue([mock<ApiKey>({ id: 'new-key' })]);
		expect(await visitV2()).toMatchObject(disconnected);
	});

	it.each([
		{ allowed: false, builder: true, readOnly: false },
		{ allowed: true, builder: false, readOnly: false },
		{ allowed: true, builder: true, readOnly: true },
	])(
		'shows connected without a prompt when allowed=$allowed, builder=$builder, readOnly=$readOnly',
		async ({ allowed, builder, readOnly }) => {
			config.endpoints.mcpBuilderEnabled = builder;
			writeAccess.setReadOnly(readOnly);
			consents.find.mockResolvedValue([
				mock<UserConsent>({ clientId: 'chatgpt', grantedAt: start }),
			]);
			rows.set(
				discoveryUserKey('owner', 'v2.oauth.chatgpt'),
				JSON.stringify({ connectedAt: start, canUsePrompt: allowed }),
			);
			expect(await service.visitV2(owner('owner'), { isTrial: true })).toMatchObject({
				hasConnectedClient: true,
				canUsePrompt: false,
			});
		},
	);
	// EOF Experiment cleanup

	it.each(['global:admin', 'global:member'])(
		'does not enroll %s even with a Claude answer or saved eligibility',
		async (slug) => {
			const saved = await visit('owner');
			const user = mock<User>({ id: 'owner', role: mock<Role>({ slug }) });

			expect((await service.visit(user, { pickedClaude: true, isTrial: true })).status).toBe(
				'inactive',
			);
			expect(rows.get(discoveryUserKey('owner', 'eligibleAt'))).toBe(String(saved.eligibleAt));
		},
	);

	it('waits for observed Assistant activity before it reads eligibility', async () => {
		activityEvents.flush.mockImplementationOnce(async () => {
			rows.set(discoveryUserKey('owner', 'assistantMutationAt'), String(start));
		});
		expect((await visit('owner')).status).toBe('excluded');
		expect(activityEvents.flush).toHaveBeenCalledOnce();
	});

	it('enrolls on the first visit without a delay', async () => {
		expect(await visit('owner')).toMatchObject({
			status: 'assigned',
			eligibleAt: start,
		});
		expect(rows.get(discoveryUserKey('owner', 'firstLoginAt'))).toBe(String(start));
	});

	it('keeps the saved eligibility after AI use', async () => {
		const assigned = await visit('owner');
		vi.setSystemTime(start + 1000);
		rows.set(discoveryUserKey('owner', 'assistantMutationAt'), String(Date.now()));
		expect(await visit('owner')).toEqual(assigned);
	});

	it('enrolls an owner still inside the former waiting period', async () => {
		vi.setSystemTime(start + 5 * 60 * 1000);
		expect(await visit('owner')).toMatchObject({
			status: 'assigned',
			eligibleAt: start,
		});
	});

	it('keeps an existing eligibility after upgrade', async () => {
		const assigned = await visit('owner');
		expect(await service.visit(owner('owner'), { pickedClaude: true, isTrial: false })).toEqual(
			assigned,
		);
		expect(await service.visit(owner('owner'))).toEqual(assigned);
	});

	it('does not assign a user who upgraded before eligibility was confirmed', async () => {
		expect((await service.visit(owner('owner'), { isTrial: true })).status).toBe('unknown');
		vi.setSystemTime(start + 60 * 60 * 1000);
		expect(
			await service.visit(owner('owner'), { pickedClaude: true, isTrial: false }),
		).toMatchObject({ status: 'excluded' });
	});

	it('recovers an empty eligibility claim after checking eligibility', async () => {
		const key = discoveryUserKey('owner', 'eligibleAt');
		rows.set(key, '');
		expect((await visit('owner')).status).toBe('assigned');
		expect(rows.get(key)).toBe(String(Date.now()));
	});

	it('stores eligibility without an instance or user variant assignment', async () => {
		const result = await visit('owner');
		expect(result).not.toHaveProperty('assignment');
		expect(rows.has(discoveryUserKey('owner', 'assignment'))).toBe(false);
		expect(rows.has('experiment.mcpDiscovery.instanceAssignment')).toBe(false);
		expect(settings.claimKey).toHaveBeenCalledExactlyOnceWith(
			discoveryUserKey('owner', 'eligibleAt'),
			String(Date.now()),
		);
	});

	it('restores eligibility saved by the previous implementation without reading its variant', async () => {
		rows.set(discoveryUserKey('owner', 'eligibleAt'), String(start));
		rows.set(
			discoveryUserKey('owner', 'assignment'),
			JSON.stringify({ variant: 'control', assignedAt: start }),
		);
		const result = await service.visit(owner('owner'));
		expect(result).toMatchObject({ status: 'assigned', eligibleAt: start });
		expect(result).not.toHaveProperty('assignment');
		expect(settings.claimKey).not.toHaveBeenCalled();
	});

	it('checks a new owner against their own Assistant history', async () => {
		rows.set(discoveryUserKey('builder', 'assistantMutationAt'), String(start));
		expect((await visit('builder')).status).toBe('excluded');
		expect((await visit('other')).status).toBe('assigned');
	});

	it('enrolls a new owner immediately after their own first login', async () => {
		expect(await visit('first')).toMatchObject({ status: 'assigned', eligibleAt: start });
		const secondLogin = start + 20 * 60 * 1000;
		rows.set(discoveryUserKey('second', 'firstLoginAt'), String(secondLogin));
		vi.setSystemTime(secondLogin);
		expect(await visit('second')).toMatchObject({ status: 'assigned', eligibleAt: secondLogin });
	});

	it('excludes an owner whose onboarding answer does not include Claude', async () => {
		expect(
			(await service.visit(owner('owner'), { pickedClaude: false, isTrial: true })).status,
		).toBe('excluded');
	});

	it('enrolls a user who already connected an MCP client', async () => {
		consents.findConnectedClients.mockResolvedValue({ rows: [], total: 1 });
		expect((await visit('owner')).status).toBe('assigned');
	});

	it('reports a new connection without changing the saved eligibility', async () => {
		await visit('owner');
		const assigned = await visit('owner');
		consents.findConnectedClients.mockResolvedValue({ rows: [], total: 1 });
		expect(await visit('owner')).toEqual({
			...assigned,
		});
	});

	it('keeps the first-login cutoff when the owner returns', async () => {
		rows.set(discoveryUserKey('owner', 'assistantMutationAt'), String(start + 45 * 60 * 1000));
		vi.setSystemTime(start + 60 * 60 * 1000);
		expect(await visit('owner')).toMatchObject({
			status: 'assigned',
			eligibleAt: start,
		});
	});

	it('does not start a login clock from an editor visit', async () => {
		expect((await visit('no-login')).status).toBe('unknown');
		expect(rows.has(discoveryUserKey('no-login', 'firstLoginAt'))).toBe(false);
	});

	it('preserves enrollment after successful MCP use', async () => {
		const before = await visit('owner');
		rows.set(discoveryUserKey('owner', 'claudeMcpUsedAt'), String(Date.now()));
		expect(await visit('owner')).toMatchObject({
			status: 'assigned',
			eligibleAt: before.eligibleAt,
			hasUsedMcp: true,
		});
	});

	it('returns to Connect after OAuth access is revoked', async () => {
		rows.set(discoveryUserKey('owner', 'claudeClient.claude-id'), '1000');
		consents.findConnectedClients.mockResolvedValue({
			rows: [mock<UserConsent>({ clientId: 'claude-id', client: { name: 'Custom client name' } })],
			total: 1,
		});
		expect((await visit('owner')).hasConnectedClaude).toBe(true);
		consents.findConnectedClients.mockResolvedValue({ rows: [], total: 0 });
		expect((await visit('owner')).hasConnectedClaude).toBe(false);
	});

	it('requires a new Claude connection after an API key rotation', async () => {
		rows.set(discoveryUserKey('owner', 'claudeApiKey.old-key'), '1000');
		apiKeys.find.mockResolvedValue([mock<ApiKey>({ id: 'old-key' })]);
		expect((await visit('owner')).hasConnectedClaude).toBe(true);
		apiKeys.find.mockResolvedValue([mock<ApiKey>({ id: 'new-key' })]);
		expect((await visit('owner')).hasConnectedClaude).toBe(false);
	});

	it('recognizes an existing Claude consent without waiting for a new request', async () => {
		consents.findConnectedClients.mockResolvedValue({
			rows: [mock<UserConsent>({ clientId: 'claude-id', client: { name: 'Claude' } })],
			total: 1,
		});
		expect((await visit('owner')).hasConnectedClaude).toBe(true);
	});

	it('leaves a missing onboarding answer unknown', async () => {
		expect((await service.visit(owner('owner'), { isTrial: true })).status).toBe('unknown');
	});

	it('excludes an account that is not trialing', async () => {
		expect(
			(await service.visit(owner('owner'), { pickedClaude: true, isTrial: false })).status,
		).toBe('excluded');
	});

	it('retries missing trial data and assigns when Cloud confirms a trial', async () => {
		vi.setSystemTime(start + 31 * 60 * 1000);
		expect(await service.visit(owner('owner'), { pickedClaude: true })).toMatchObject({
			status: 'unknown',
		});
		expect(settings.claimKey).not.toHaveBeenCalled();
		expect((await visit('owner')).status).toBe('assigned');
	});

	it('waits for an unfinished Assistant write instead of excluding or enrolling', async () => {
		vi.setSystemTime(start + 31 * 60 * 1000);
		rows.set(discoveryUserKey('owner', 'assistantMutationAt'), '');
		expect((await visit('owner')).status).toBe('unknown');
		expect(rows.has(discoveryUserKey('owner', 'eligibleAt'))).toBe(false);
		rows.set(discoveryUserKey('owner', 'assistantMutationAt'), String(start));
		expect((await visit('owner')).status).toBe('excluded');
	});

	it('does not hide entry points for an unfinished MCP write', async () => {
		vi.setSystemTime(start + 31 * 60 * 1000);
		rows.set(discoveryUserKey('owner', 'claudeMcpUsedAt'), '');
		expect(await visit('owner')).toMatchObject({ status: 'assigned', hasUsedMcp: false });
		rows.set(discoveryUserKey('owner', 'claudeMcpUsedAt'), String(Date.now()));
		expect(await visit('owner')).toMatchObject({ status: 'assigned', hasUsedMcp: true });
	});

	it('does not count an unfinished credential observation as a connection', async () => {
		vi.setSystemTime(start + 31 * 60 * 1000);
		apiKeys.find.mockResolvedValue([mock<ApiKey>({ id: 'key' })]);
		rows.set(discoveryUserKey('owner', 'claudeApiKey.key'), '');
		expect(await visit('owner')).toMatchObject({ hasConnectedClaude: false });
	});
});
// EOF Experiment cleanup
