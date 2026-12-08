import { INSTANCE_AI_CLOUD_BROWSER_FLAG } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService, PostHogClient } from '@n8n/backend-services';
import type { User, UserRepository } from '@n8n/db';
import type { DomainAccessTracker } from '@n8n/instance-ai';
import type { InstanceSettings } from 'n8n-core';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import type { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import type { BrowserDomainGate } from '../browser/browser.helpers';
import type { SavedLoginPolicy } from '../browser/cloud-browser-saved-login-policy';
import { CloudBrowserLocalMcpServer } from '../browser/cloud-browser-local-mcp-server';
import { InstanceAiCloudBrowserService } from '../browser/instance-ai-cloud-browser.service';

vi.mock('node:fs/promises', () => ({ mkdir: vi.fn().mockResolvedValue(undefined) }));

// Wraps the real tools in a spy, so a test can check the options the service passes.
const { createBrowserTools } = vi.hoisted(() => ({ createBrowserTools: vi.fn() }));
vi.mock('@n8n/mcp-browser', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/mcp-browser')>();
	createBrowserTools.mockImplementation(actual.createBrowserTools);
	return { ...actual, createBrowserTools };
});

describe('InstanceAiCloudBrowserService', () => {
	let service: InstanceAiCloudBrowserService;
	const userRepository = mock<UserRepository>();
	const credentialsService = mock<CredentialsService>();
	const postHogClient = mock<PostHogClient>();
	const eventService = mock<EventService>();
	const domainGate: BrowserDomainGate = { tracker: mock<DomainAccessTracker>(), runId: 'run-1' };
	const getSavedLoginPolicy = (): SavedLoginPolicy => ({ mode: 'all', sites: [] });
	let release: ReturnType<typeof vi.spyOn>;
	let aiGatewayBrowserUseService: ReturnType<typeof mock<AiGatewayBrowserUseService>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let instanceSettings: { isMultiMain: boolean };

	beforeEach(() => {
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		aiGatewayBrowserUseService = mock<AiGatewayBrowserUseService>();
		aiGatewayBrowserUseService.isGatewayBrowserUseEnabled.mockReturnValue(true);
		postHogClient.getFeatureFlagForInstance.mockReset();
		postHogClient.getFeatureFlagForInstance.mockResolvedValue(true);
		instanceSettings = { isMultiMain: false };
		service = new InstanceAiCloudBrowserService(
			logger,
			aiGatewayBrowserUseService,
			userRepository,
			credentialsService,
			postHogClient,
			instanceSettings as InstanceSettings,
			eventService,
			mock<CredentialsOverwrites>(),
		);
		release = vi.spyOn(CloudBrowserLocalMcpServer.prototype, 'release').mockResolvedValue();
	});

	afterEach(() => vi.restoreAllMocks());

	it('creates one server per task and finds it by task id', async () => {
		const first = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const other = await service.createServer(
			'user-1',
			'thread-1',
			'task-2',
			domainGate,
			getSavedLoginPolicy,
		);

		expect(
			await service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
		).toBe(first);
		expect(other).not.toBe(first);
		expect(service.findServer('task-1')).toBe(first);
		expect(service.findServer('task-3')).toBeUndefined();
	});

	it('creates a single server when two calls for a task overlap', async () => {
		const [first, second] = await Promise.all([
			service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
			service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
		]);

		expect(second).toBe(first);
	});

	it('refuses to return a task server to another user', async () => {
		await service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy);

		await expect(
			service.createServer('user-2', 'thread-2', 'task-1', domainGate, getSavedLoginPolicy),
		).rejects.toThrow('Cloud browser task belongs to another user');
	});

	it('releases the task server and forgets it', async () => {
		await service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy);

		await service.release('task-1');

		expect(release).toHaveBeenCalledTimes(1);
		expect(service.findServer('task-1')).toBeUndefined();
	});

	it('does nothing when releasing a task without a server', async () => {
		await service.release('task-1');

		expect(release).not.toHaveBeenCalled();
	});

	it('releases every server on shutdown', async () => {
		await service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy);
		await service.createServer('user-2', 'thread-2', 'task-2', domainGate, getSavedLoginPolicy);

		await service.shutdown();

		expect(release).toHaveBeenCalledTimes(2);
		expect(service.findServer('task-1')).toBeUndefined();
		expect(service.findServer('task-2')).toBeUndefined();
	});

	it('gives the server the real browser tools, without the hidden ones', async () => {
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);

		const names = server.getAvailableTools().map((tool) => tool.name);

		expect(names).toEqual(expect.arrayContaining(['browser_start_session', 'browser_navigate']));
		for (const hidden of [
			'browser_connect',
			'browser_disconnect',
			'browser_storage',
			'browser_evaluate',
			'browser_upload',
		]) {
			expect(names).not.toContain(hidden);
		}
		expect(
			server.getAvailableTools().every((tool) => tool.annotations?.category === 'browser'),
		).toBe(true);
	});

	it('limits the page events that each page keeps and releases console handles', async () => {
		await service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy);

		expect(createBrowserTools).toHaveBeenCalledWith(
			{ mode: 'remote' },
			expect.objectContaining({ maxPageEventEntries: 1000, releaseConsoleHandles: true }),
		);
	});

	it('gives the server the domain gate', async () => {
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);

		expect(server['domainGate']).toBe(domainGate);
	});

	it('gives the server the newest domain gate when a task asks for it again', async () => {
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const newGate: BrowserDomainGate = {
			tracker: mock<DomainAccessTracker>(),
			runId: 'run-2',
			permissionMode: 'blocked',
		};

		expect(
			await service.createServer('user-1', 'thread-1', 'task-1', newGate, getSavedLoginPolicy),
		).toBe(server);
		expect(server['domainGate']).toBe(newGate);
	});

	it('creates credentials as the task user', async () => {
		const user = mock<User>({ id: 'user-1' });
		userRepository.findOne.mockResolvedValue(user);
		credentialsService.createUnmanagedCredential.mockResolvedValue({ id: 'cred-1' } as never);
		credentialsService.findCredentialOwningProject.mockResolvedValue(undefined);
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const payload = { name: 'Acme API', type: 'httpHeaderAuth', data: {} };

		const result = await server['options'].toolContext.createCredential?.(payload);

		expect(result).toEqual({ credentialId: 'cred-1' });
		expect(userRepository.findOne).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: 'user-1' } }),
		);
		expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(payload, user);
		expect(eventService.emit).toHaveBeenCalledWith(
			'credentials-created',
			expect.objectContaining({ user, credentialId: 'cred-1' }),
		);
	});

	it('gives each task its own secrets buffer', async () => {
		const first = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const second = await service.createServer(
			'user-1',
			'thread-1',
			'task-2',
			domainGate,
			getSavedLoginPolicy,
		);

		first['options'].toolContext.secretsBuffer?.capture('acme', 'apiKey', 'secret');

		expect(second['options'].toolContext.secretsBuffer?.getFields('acme')).toBeUndefined();
	});

	it('gives the tools the system temp folder, without creating a folder', async () => {
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);

		expect(server['options'].toolContext.dir).toBe(tmpdir());
		expect(mkdir).not.toHaveBeenCalled();
	});

	describe('getLiveView', () => {
		it("passes on the server's live view to its owner", async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			vi.spyOn(server, 'getLiveView').mockResolvedValue({
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
			});

			expect(await service.getLiveView('user-1', 'thread-1', 'task-1')).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
			});
		});

		it.each([
			['another user', 'user-2', 'thread-1'],
			['another thread', 'user-1', 'thread-2'],
		])('reads as not found for %s', async (_, userId, threadId) => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const getLiveView = vi.spyOn(server, 'getLiveView');

			expect(await service.getLiveView(userId, threadId, 'task-1')).toEqual({
				status: 'not-found',
			});
			expect(getLiveView).not.toHaveBeenCalled();
		});

		it('reads as not found for a task with no server', async () => {
			expect(await service.getLiveView('user-1', 'thread-1', 'task-1')).toEqual({
				status: 'not-found',
			});
		});
	});

	describe('giveControlToUser', () => {
		it("passes on the server's answer to its owner", async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const giveControlToUser = vi
				.spyOn(server, 'giveControlToUser')
				.mockReturnValue('No browser session is open.');

			expect(service.giveControlToUser('user-1', 'thread-1', 'task-1')).toBe(
				'No browser session is open.',
			);
			expect(giveControlToUser).toHaveBeenCalledTimes(1);
		});

		it.each([
			['another user', 'user-2', 'thread-1'],
			['another thread', 'user-1', 'thread-2'],
		])('says the task is not running for %s', async (_, userId, threadId) => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const giveControlToUser = vi.spyOn(server, 'giveControlToUser');

			expect(service.giveControlToUser(userId, threadId, 'task-1')).toBe(
				'This browser task is not running.',
			);
			expect(giveControlToUser).not.toHaveBeenCalled();
		});

		it('says the task is not running for a task with no server', () => {
			expect(service.giveControlToUser('user-1', 'thread-1', 'task-1')).toBe(
				'This browser task is not running.',
			);
		});
	});

	describe('getLoginToSave', () => {
		it("passes on the server's answer to its owner, with ISO dates", async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const getLoginToSave = vi.spyOn(server, 'getLoginToSave').mockResolvedValue({
				domain: 'example.com',
				replacesSavedLoginFrom: new Date('2026-11-12T10:00:00.000Z'),
			});

			expect(await service.getLoginToSave('user-1', 'thread-1', 'task-1')).toEqual({
				domain: 'example.com',
				replacesSavedLoginFrom: '2026-11-12T10:00:00.000Z',
			});
			expect(getLoginToSave).toHaveBeenCalledTimes(1);
		});

		it('returns only the site when the save replaces no saved login', async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			vi.spyOn(server, 'getLoginToSave').mockResolvedValue({ domain: 'example.com' });

			expect(await service.getLoginToSave('user-1', 'thread-1', 'task-1')).toEqual({
				domain: 'example.com',
			});
		});

		it.each([
			['another user', 'user-2', 'thread-1'],
			['another thread', 'user-1', 'thread-2'],
		])('returns no site for %s', async (_, userId, threadId) => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const getLoginToSave = vi.spyOn(server, 'getLoginToSave');

			expect(await service.getLoginToSave(userId, threadId, 'task-1')).toEqual({});
			expect(getLoginToSave).not.toHaveBeenCalled();
		});

		it('returns no site for a task with no server', async () => {
			expect(await service.getLoginToSave('user-1', 'thread-1', 'task-1')).toEqual({});
		});
	});

	describe('returnControlToAgent', () => {
		it('passes the note to the server of its owner', async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const returnControlToAgent = vi
				.spyOn(server, 'returnControlToAgent')
				.mockResolvedValue({ returned: true, loginWillBeSaved: false });

			expect(
				await service.returnControlToAgent('user-1', 'thread-1', 'task-1', { note: 'Signed in' }),
			).toEqual({ returned: true, loginWillBeSaved: false });
			expect(returnControlToAgent).toHaveBeenCalledWith('Signed in', undefined);
		});

		it.each([
			['another user', 'user-2', 'thread-1'],
			['another thread', 'user-1', 'thread-2'],
		])('says the task is not running for %s', async (_, userId, threadId) => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const returnControlToAgent = vi.spyOn(server, 'returnControlToAgent');

			expect(await service.returnControlToAgent(userId, threadId, 'task-1')).toEqual({
				returned: false,
				error: 'This browser task is not running.',
			});
			expect(returnControlToAgent).not.toHaveBeenCalled();
		});

		it('says the task is not running for a task with no server', async () => {
			expect(await service.returnControlToAgent('user-1', 'thread-1', 'task-1')).toEqual({
				returned: false,
				error: 'This browser task is not running.',
			});
		});
	});

	describe('isAvailable', () => {
		beforeEach(() => {
			postHogClient.getFeatureFlagForInstance.mockReset();
			postHogClient.getFeatureFlagForInstance.mockResolvedValue(true);
		});

		it('is available when the gateway can create browser sessions and the flag is on', async () => {
			expect(await service.isAvailable()).toBe(true);
			expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
				INSTANCE_AI_CLOUD_BROWSER_FLAG,
			);
		});

		it('is not available when the gateway cannot create browser sessions, and does not read the flag', async () => {
			aiGatewayBrowserUseService.isGatewayBrowserUseEnabled.mockReturnValue(false);

			expect(await service.isAvailable()).toBe(false);
			expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
		});

		it.each([
			['off', false],
			['missing', undefined],
			['a variant string', 'variant'],
		])('is not available when the flag is %s', async (_label, value) => {
			postHogClient.getFeatureFlagForInstance.mockResolvedValue(value);

			expect(await service.isAvailable()).toBe(false);
		});

		it('is not available on a multi-main instance, and does not read the flag', async () => {
			instanceSettings.isMultiMain = true;

			expect(await service.isAvailable()).toBe(false);
			expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
		});
	});

	it('refuses to create a server when the gateway cannot create browser sessions', async () => {
		aiGatewayBrowserUseService.isGatewayBrowserUseEnabled.mockReturnValue(false);

		await expect(
			service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
		).rejects.toThrow('The cloud browser is not available on this instance');
		expect(service.findServer('task-1')).toBeUndefined();
	});

	it('refuses to create a server when the rollout flag is off', async () => {
		postHogClient.getFeatureFlagForInstance.mockResolvedValue(false);

		await expect(
			service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
		).rejects.toThrow('The cloud browser is not available on this instance');
		expect(service.findServer('task-1')).toBeUndefined();
	});

	it('lets a later call create the server after a creation fails', async () => {
		aiGatewayBrowserUseService.isGatewayBrowserUseEnabled.mockReturnValueOnce(false);
		await expect(
			service.createServer('user-1', 'thread-1', 'task-1', domainGate, getSavedLoginPolicy),
		).rejects.toThrow();

		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);

		expect(service.findServer('task-1')).toBe(server);
	});

	it('creates and releases sessions through the gateway for the task', async () => {
		aiGatewayBrowserUseService.createSession.mockResolvedValue({
			id: 'sess-1',
			connectUrl: 'wss://connect',
			region: 'us-west-2',
		});
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const { sessionProvider, scope } = server['options'];

		await expect(sessionProvider.createSession(scope, { proxyCountry: 'DE' })).resolves.toEqual({
			id: 'sess-1',
			connectUrl: 'wss://connect',
			regionId: 'us-west-2',
			regionCountry: 'US',
		});
		await sessionProvider.releaseSession(scope, 'sess-1');

		const attribution = { instanceAiThreadId: 'thread-1', instanceAiTaskId: 'task-1' };
		expect(aiGatewayBrowserUseService.createSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution,
			proxyCountry: 'DE',
		});
		expect(aiGatewayBrowserUseService.releaseSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution,
			sessionId: 'sess-1',
		});
	});

	it("gives a session the country that the gateway's region is in", async () => {
		aiGatewayBrowserUseService.createSession.mockResolvedValue({
			id: 'sess-1',
			connectUrl: 'wss://connect',
			region: 'eu-central-1',
		});
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const { sessionProvider, scope } = server['options'];

		await expect(sessionProvider.createSession(scope)).resolves.toStrictEqual({
			id: 'sess-1',
			connectUrl: 'wss://connect',
			regionCountry: 'DE',
			regionId: 'eu-central-1',
		});
	});

	it.each(['mars-north-1', 'constructor'])(
		'gives a session no country for the region %s',
		async (region) => {
			aiGatewayBrowserUseService.createSession.mockResolvedValue({
				id: 'sess-1',
				connectUrl: 'wss://connect',
				region,
			});
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const { sessionProvider, scope } = server['options'];

			await expect(sessionProvider.createSession(scope)).resolves.toStrictEqual({
				id: 'sess-1',
				connectUrl: 'wss://connect',
				regionId: region,
			});
		},
	);

	it("gets a session's live view link through the gateway for the task", async () => {
		aiGatewayBrowserUseService.getLiveView.mockResolvedValue({
			debuggerFullscreenUrl: 'https://live.example.com/1',
			pages: [],
		});
		const server = await service.createServer(
			'user-1',
			'thread-1',
			'task-1',
			domainGate,
			getSavedLoginPolicy,
		);
		const { sessionProvider, scope } = server['options'];

		await expect(sessionProvider.getSessionLiveViewUrl(scope, 'sess-1')).resolves.toBe(
			'https://live.example.com/1',
		);
		expect(aiGatewayBrowserUseService.getLiveView).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'thread-1', instanceAiTaskId: 'task-1' },
			sessionId: 'sess-1',
		});
	});

	describe('live view of a window', () => {
		const pages = [
			{ id: 'TARGET-1', debuggerFullscreenUrl: 'https://live.example.com/tab-1' },
			{ id: 'TARGET-2', debuggerFullscreenUrl: 'https://live.example.com/tab-2' },
		];

		beforeEach(() => {
			aiGatewayBrowserUseService.getLiveView.mockResolvedValue({
				debuggerFullscreenUrl: 'https://live.example.com/1',
				pages,
			});
		});

		it('gets the live view of the tab with the target id', async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const { sessionProvider, scope } = server['options'];

			await expect(
				sessionProvider.getSessionLiveViewUrl(scope, 'sess-1', 'TARGET-2'),
			).resolves.toBe('https://live.example.com/tab-2');
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('gets the first tab and logs a warning when no tab has the target id', async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const { sessionProvider, scope } = server['options'];

			await expect(
				sessionProvider.getSessionLiveViewUrl(scope, 'sess-1', 'TARGET-9'),
			).resolves.toBe('https://live.example.com/1');
			expect(logger.warn).toHaveBeenCalledWith(
				'Cloud browser window not found in its live view, showing the first tab',
				{ taskId: 'task-1', tabCount: 2 },
			);
		});

		it('gets the first tab without a target id', async () => {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			const { sessionProvider, scope } = server['options'];

			await expect(sessionProvider.getSessionLiveViewUrl(scope, 'sess-1')).resolves.toBe(
				'https://live.example.com/1',
			);
		});
	});

	const savedContext = {
		id: 'ctx-1',
		domain: 'example.com',
		region: 'eu-central-1',
		proxyCountry: 'DE',
		proxyCity: 'BERLIN',
		savedAt: new Date('2026-11-01T10:00:00.000Z'),
		lastUsedAt: new Date('2026-11-02T09:30:00.000Z'),
	};

	const savedLoginProfile = {
		id: 'ctx-1',
		domain: 'example.com',
		savedAt: savedContext.savedAt,
		lastUsedAt: savedContext.lastUsedAt,
		savedLocation: { regionId: 'eu-central-1', proxyCountry: 'DE', proxyCity: 'BERLIN' },
	};

	describe('saved logins', () => {
		it("lists the user's saved logins with ISO dates", async () => {
			aiGatewayBrowserUseService.listSavedContexts.mockResolvedValue([savedContext]);

			expect(await service.listSavedLogins('user-1')).toEqual([
				{
					id: 'ctx-1',
					domain: 'example.com',
					savedAt: '2026-11-01T10:00:00.000Z',
					lastUsedAt: '2026-11-02T09:30:00.000Z',
				},
			]);
			expect(aiGatewayBrowserUseService.listSavedContexts).toHaveBeenCalledWith({
				userId: 'user-1',
			});
		});

		it("deletes one of the user's saved logins", async () => {
			await service.deleteSavedLogin('user-1', 'ctx-1');

			expect(aiGatewayBrowserUseService.deleteContext).toHaveBeenCalledWith({
				userId: 'user-1',
				contextId: 'ctx-1',
			});
		});

		it.each([
			[
				'the gateway cannot create browser sessions',
				() => {
					aiGatewayBrowserUseService.isGatewayBrowserUseEnabled.mockReturnValue(false);
				},
			],
			[
				'the rollout flag is off',
				() => {
					postHogClient.getFeatureFlagForInstance.mockResolvedValue(false);
				},
			],
		])('refuses to list or delete saved logins when %s', async (_, makeUnavailable) => {
			makeUnavailable();

			await expect(service.listSavedLogins('user-1')).rejects.toThrow(
				'The cloud browser is not available on this instance',
			);
			await expect(service.deleteSavedLogin('user-1', 'ctx-1')).rejects.toThrow(
				'The cloud browser is not available on this instance',
			);
			expect(aiGatewayBrowserUseService.listSavedContexts).not.toHaveBeenCalled();
			expect(aiGatewayBrowserUseService.deleteContext).not.toHaveBeenCalled();
		});
	});

	describe('login profiles through the gateway', () => {
		const attribution = { instanceAiThreadId: 'thread-1', instanceAiTaskId: 'task-1' };

		async function getSessionProvider() {
			const server = await service.createServer(
				'user-1',
				'thread-1',
				'task-1',
				domainGate,
				getSavedLoginPolicy,
			);
			return server['options'];
		}

		it('opens a session with the region, the proxy city and the login profile', async () => {
			aiGatewayBrowserUseService.createSession.mockResolvedValue({
				id: 'sess-1',
				connectUrl: 'wss://connect',
				region: 'eu-central-1',
			});
			const { sessionProvider, scope } = await getSessionProvider();

			await sessionProvider.createSession(scope, {
				regionId: 'eu-central-1',
				proxyCountry: 'DE',
				proxyCity: 'BERLIN',
				loginProfileId: 'ctx-1',
			});

			expect(aiGatewayBrowserUseService.createSession).toHaveBeenCalledWith({
				userId: 'user-1',
				attribution,
				region: 'eu-central-1',
				proxyCountry: 'DE',
				proxyCity: 'BERLIN',
				contextId: 'ctx-1',
			});
		});

		it('creates a login profile as a context for the task', async () => {
			aiGatewayBrowserUseService.createContext.mockResolvedValue({ id: 'ctx-1' });
			const { sessionProvider, scope } = await getSessionProvider();

			await expect(sessionProvider.createLoginProfile(scope)).resolves.toBe('ctx-1');
			expect(aiGatewayBrowserUseService.createContext).toHaveBeenCalledWith({
				userId: 'user-1',
				attribution,
			});
		});

		it('saves a login profile as a context, where its session runs', async () => {
			aiGatewayBrowserUseService.saveContext.mockResolvedValue(savedContext);
			const { sessionProvider, scope } = await getSessionProvider();

			await expect(
				sessionProvider.saveLoginProfile(scope, {
					id: 'ctx-1',
					domain: 'example.com',
					location: { regionId: 'eu-central-1', proxyCountry: 'DE', proxyCity: 'BERLIN' },
				}),
			).resolves.toEqual(savedLoginProfile);
			expect(aiGatewayBrowserUseService.saveContext).toHaveBeenCalledWith({
				userId: 'user-1',
				attribution,
				contextId: 'ctx-1',
				domain: 'example.com',
				region: 'eu-central-1',
				proxyCountry: 'DE',
				proxyCity: 'BERLIN',
			});
		});

		it('gives a saved login profile without a proxy only its region', async () => {
			const { proxyCountry, proxyCity, ...withoutProxy } = savedContext;
			aiGatewayBrowserUseService.saveContext.mockResolvedValue(withoutProxy);
			const { sessionProvider, scope } = await getSessionProvider();

			const loginProfile = await sessionProvider.saveLoginProfile(scope, {
				id: 'ctx-1',
				domain: 'example.com',
				location: { regionId: 'eu-central-1' },
			});

			expect(loginProfile.savedLocation).toStrictEqual({ regionId: 'eu-central-1' });
		});

		it('deletes a login profile as a context', async () => {
			const { sessionProvider, scope } = await getSessionProvider();

			await sessionProvider.deleteLoginProfile(scope, 'ctx-1');

			expect(aiGatewayBrowserUseService.deleteContext).toHaveBeenCalledWith({
				userId: 'user-1',
				contextId: 'ctx-1',
			});
		});

		it("lists the user's saved login profiles", async () => {
			aiGatewayBrowserUseService.listSavedContexts.mockResolvedValue([savedContext]);
			const { sessionProvider, scope } = await getSessionProvider();

			await expect(sessionProvider.listSavedLoginProfiles(scope)).resolves.toEqual([
				savedLoginProfile,
			]);
			expect(aiGatewayBrowserUseService.listSavedContexts).toHaveBeenCalledWith({
				userId: 'user-1',
			});
		});

		it("lists the user's saved login profiles for a domain", async () => {
			aiGatewayBrowserUseService.listSavedContexts.mockResolvedValue([savedContext]);
			const { sessionProvider, scope } = await getSessionProvider();

			await expect(sessionProvider.listSavedLoginProfiles(scope, 'example.com')).resolves.toEqual([
				savedLoginProfile,
			]);
			expect(aiGatewayBrowserUseService.listSavedContexts).toHaveBeenCalledWith({
				userId: 'user-1',
				domain: 'example.com',
			});
		});
	});
});
