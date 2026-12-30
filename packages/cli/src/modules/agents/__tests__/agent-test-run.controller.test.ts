import type { Agent as RuntimeAgent, BuiltTool } from '@n8n/agents';
import {
	AgentTestRunResetDto,
	AgentTestWorldOptionsRequestDto,
	AgentTestWorldResourceLocatorRequestDto,
	AgentTestWorldResourceMapperFieldsRequestDto,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService, Publisher, TelemetryProxy } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import express, { json, type Response } from 'express';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import type { AuthService } from '@/auth/auth.service';
import { ControllerRegistry } from '@/controller.registry';
import type { License } from '@/license';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { LastActiveAtService } from '@/services/last-active-at.service';
import { RateLimitService } from '@/services/rate-limit.service';

import type { AgentRuntime, AgentRuntimeLoaderService } from '../agent-runtime-loader.service';
import { AgentTestRunController } from '../agent-test-run.controller';
import { HeldActionCommitService } from '../simulation/held-action-commit.service';
import type { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';
import { SimulationSession } from '../simulation/simulation-session';
import type { SimulationSessionService } from '../simulation/simulation-session.service';
import type { TestWorldNodeParametersService } from '../simulation/test-world-node-parameters.service';
import type { SimulationWorld } from '../simulation/tool-simulation.contracts';

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

describe('AgentTestRunController', () => {
	const user = mock<User>({ id: 'user-1' });
	const req = mock<AuthenticatedRequest<{ projectId: string }>>({ user });

	beforeEach(() => {
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	it('lists which tools can run in a test run', async () => {
		const sessions = mock<SimulationSessionService>();
		sessions.describeTools.mockResolvedValue([
			{ toolName: 'Send_Slack', kind: 'node', testability: 'simulated' },
		]);
		const controller = new AgentTestRunController(
			mock<SafeTestingFlagGate>(),
			sessions,
			mock<HeldActionCommitService>(),
			mock<Publisher>(),
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);

		await expect(
			controller.listTestRunTools(req, mock<Response>(), 'project-1', 'agent-1'),
		).resolves.toEqual({
			tools: [{ toolName: 'Send_Slack', kind: 'node', testability: 'simulated' }],
		});
		expect(sessions.describeTools).toHaveBeenCalledWith('agent-1', 'project-1', user);
	});

	it('returns 404 while the flag is off for listTestRunTools', async () => {
		const sessions = mock<SimulationSessionService>();
		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));
		const controller = new AgentTestRunController(
			flagGate,
			sessions,
			mock<HeldActionCommitService>(),
			mock<Publisher>(),
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);

		await expect(
			controller.listTestRunTools(req, mock<Response>(), 'project-1', 'agent-1'),
		).rejects.toThrow(NotFoundError);
		expect(sessions.describeTools).not.toHaveBeenCalled();
	});

	describe('node setting lists of a test chat', () => {
		const payload = AgentTestWorldOptionsRequestDto.parse({
			path: 'parameters.teamId',
			nodeTypeAndVersion: { name: 'n8n-nodes-base.linearTool', version: 1.1 },
			currentNodeParameters: {},
			methodName: 'getTeams',
			testChatId: ' chat-1 ',
		});

		function controllerWith(flagGate = mock<SafeTestingFlagGate>()) {
			const lists = mock<TestWorldNodeParametersService>();
			lists.getOptions.mockResolvedValue({ result: [{ name: 'Engineering', value: 'team-1' }] });
			const controller = new AgentTestRunController(
				flagGate,
				mock<SimulationSessionService>(),
				mock<HeldActionCommitService>(),
				mock<Publisher>(),
				mock<Logger>(),
				lists,
			);
			return { controller, lists };
		}

		it('asks the test world of the chat for the items of a dropdown', async () => {
			const { controller, lists } = controllerWith();

			await expect(
				controller.getTestWorldOptions(req, mock<Response>(), 'project-1', 'agent-1', payload),
			).resolves.toEqual({ result: [{ name: 'Engineering', value: 'team-1' }] });
			expect(lists.getOptions).toHaveBeenCalledWith(
				{ user, projectId: 'project-1', agentId: 'agent-1' },
				expect.objectContaining({ testChatId: 'chat-1', methodName: 'getTeams' }),
			);
		});

		it('returns 404 while the flag is off', async () => {
			const flagGate = mock<SafeTestingFlagGate>();
			flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));
			const { controller, lists } = controllerWith(flagGate);

			await expect(
				controller.getTestWorldOptions(req, mock<Response>(), 'project-1', 'agent-1', payload),
			).rejects.toThrow(NotFoundError);
			expect(lists.getOptions).not.toHaveBeenCalled();
		});

		it('asks the test world for the results of a resource locator and the fields of a mapper', async () => {
			const { controller, lists } = controllerWith();
			lists.getResourceLocatorResults.mockResolvedValue({ result: { results: [] } });
			lists.getResourceMappingFields.mockResolvedValue({ result: { fields: [] } });
			const locator = AgentTestWorldResourceLocatorRequestDto.parse(payload);
			const mapper = AgentTestWorldResourceMapperFieldsRequestDto.parse(payload);
			const owner = { user, projectId: 'project-1', agentId: 'agent-1' };

			await expect(
				controller.getTestWorldResourceLocatorResults(
					req,
					mock<Response>(),
					'project-1',
					'agent-1',
					locator,
				),
			).resolves.toEqual({ result: { results: [] } });
			await expect(
				controller.getTestWorldResourceMapperFields(
					req,
					mock<Response>(),
					'project-1',
					'agent-1',
					mapper,
				),
			).resolves.toEqual({ result: { fields: [] } });
			expect(lists.getResourceLocatorResults).toHaveBeenCalledWith(owner, locator);
			expect(lists.getResourceMappingFields).toHaveBeenCalledWith(owner, mapper);
		});

		it('returns 404 for the resource locator and mapper routes while the flag is off', async () => {
			const flagGate = mock<SafeTestingFlagGate>();
			flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));
			const { controller, lists } = controllerWith(flagGate);
			const locator = AgentTestWorldResourceLocatorRequestDto.parse(payload);
			const mapper = AgentTestWorldResourceMapperFieldsRequestDto.parse(payload);

			await expect(
				controller.getTestWorldResourceLocatorResults(
					req,
					mock<Response>(),
					'project-1',
					'agent-1',
					locator,
				),
			).rejects.toThrow(NotFoundError);
			await expect(
				controller.getTestWorldResourceMapperFields(
					req,
					mock<Response>(),
					'project-1',
					'agent-1',
					mapper,
				),
			).rejects.toThrow(NotFoundError);
			expect(lists.getResourceLocatorResults).not.toHaveBeenCalled();
			expect(lists.getResourceMappingFields).not.toHaveBeenCalled();
		});

		it('rejects a blank test chat ID', () => {
			const body = { ...payload, testChatId: '  ' };
			expect(AgentTestWorldOptionsRequestDto.safeParse(body).success).toBe(false);
		});
	});

	it('returns 404 while the flag is off for commitHeldActions', async () => {
		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));
		const commitService = mock<HeldActionCommitService>();
		const controller = new AgentTestRunController(
			flagGate,
			mock<SimulationSessionService>(),
			commitService,
			mock<Publisher>(),
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);

		await expect(
			controller.commitHeldActions(req, mock<Response>(), 'project-1', 'agent-1', {
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			}),
		).rejects.toThrow(NotFoundError);
		expect(commitService.commitHeldActions).not.toHaveBeenCalled();
	});

	describe('POST /:agentId/test-run/commit through the controller registry', () => {
		const commitPath = '/rest/projects/project-1/agents/v2/agent-1/test-run/commit';
		let app: express.Express;
		let commitService: ReturnType<typeof mock<HeldActionCommitService>>;

		beforeEach(() => {
			commitService = mock<HeldActionCommitService>();
			commitService.commitHeldActions.mockResolvedValue({
				committedAt: '2026-11-30T00:00:00.000Z',
				results: [{ actionId: 'tc-1', toolName: 'send_slack', status: 'done' }],
			});
			Container.set(
				AgentTestRunController,
				new AgentTestRunController(
					mock<SafeTestingFlagGate>(),
					mock<SimulationSessionService>(),
					commitService,
					mock<Publisher>(),
					mock<Logger>(),
					mock<TestWorldNodeParametersService>(),
				),
			);

			const authService = mock<AuthService>();
			authService.createAuthMiddleware.mockReturnValue(async (authRequest, _response, next) => {
				(authRequest as AuthenticatedRequest).user = user;
				next();
			});
			const lastActiveAtService = mock<LastActiveAtService>();
			lastActiveAtService.middleware.mockImplementation(async (_request, _response, next) => {
				next();
			});
			// Activate only this controller, with the route metadata that its decorators registered.
			const allMetadata = Container.get(ControllerRegistryMetadata);
			const metadata = {
				controllerClasses: [AgentTestRunController],
				getControllerMetadata: (controllerClass: Controller) =>
					allMetadata.getControllerMetadata(controllerClass),
			} as unknown as ControllerRegistryMetadata;

			app = express();
			app.use(json());
			new ControllerRegistry(
				mock<License>(),
				authService,
				mock<GlobalConfig>({ endpoints: { rest: 'rest' } }),
				metadata,
				lastActiveAtService,
				new RateLimitService(),
				mock<EventService>(),
			).activate(app);
		});

		it('passes the parsed body to the commit service', async () => {
			const response = await request(app)
				.post(commitPath)
				.send({ testChatId: 'chat-1', executionId: 'exec-1', actionIds: ['tc-1'] })
				.expect(200);

			expect(response.body.data.results).toEqual([
				{ actionId: 'tc-1', toolName: 'send_slack', status: 'done' },
			]);
			expect(commitService.commitHeldActions).toHaveBeenCalledWith({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				testChatId: 'chat-1',
				executionId: 'exec-1',
				actionIds: ['tc-1'],
			});
		});

		it('answers 400 for an invalid body and replays nothing', async () => {
			await request(app).post(commitPath).send({ testChatId: 'chat-1', actionIds: [] }).expect(400);

			expect(commitService.commitHeldActions).not.toHaveBeenCalled();
		});
	});

	it('replays held actions once through POST /:agentId/test-run/commit and returns already_committed on duplicate calls', async () => {
		const world: SimulationWorld = {
			worldId: 'world-1',
			backend: 'llm-mock',
			handleRequest: vi.fn().mockResolvedValue({
				outcome: 'served',
				source: 'world_state',
				status: 200,
				body: { ok: true },
			}),
		};
		const session = new SimulationSession({
			testChatId: 'chat-1',
			world,
			capabilities: [{ toolName: 'send_slack', kind: 'node', testability: 'simulated' }],
		});

		const realHandler = vi.fn().mockResolvedValue({ ok: true });
		const additionalData = mock<IWorkflowExecuteAdditionalData>();
		session.instrumentation().configureToolAdditionalData?.(additionalData, {
			toolName: 'send_slack',
			toolKind: 'node',
		});
		const slackNode = mock<INode>({ type: 'n8n-nodes-base.slack', name: 'Slack' });
		const simTool: BuiltTool = {
			name: 'send_slack',
			description: 'Send Slack',
			metadata: {
				kind: 'node',
				nodeType: 'n8n-nodes-base.slack',
				nodeParameters: { operation: 'post' },
			},
			handler: async () =>
				await additionalData.evalLlmMockHandler!(
					{ url: 'https://slack.com/api/chat.postMessage', method: 'POST', body: { text: 'Hi' } },
					slackNode,
				),
		};

		await session.interceptor(
			{ tool: simTool, toolCallId: 'tc-1', input: { channel: '#general', text: 'Hi' } },
			async () => await simTool.handler!({}, {}),
		);
		expect(realHandler).not.toHaveBeenCalled();

		const sessions = mock<SimulationSessionService>();
		sessions.getSession.mockResolvedValue(session);
		sessions.claimHeldAction.mockResolvedValue({});
		sessions.holdTestChat.mockResolvedValue({
			signal: new AbortController().signal,
			release: async () => {},
		});

		const agent = {
			declaredTools: [{ name: 'send_slack', description: 'Send Slack', handler: realHandler }],
			listMcpTools: vi.fn().mockResolvedValue([]),
		} as unknown as RuntimeAgent;
		const runtimeLoader = mock<AgentRuntimeLoaderService>();
		runtimeLoader.loadRuntime.mockResolvedValue(mock<AgentRuntime>({ agent }));
		runtimeLoader.closeRuntime.mockResolvedValue(undefined);

		const commitService = new HeldActionCommitService(
			mock<Logger>(),
			sessions,
			runtimeLoader,
			mock<TelemetryProxy>(),
		);
		const controller = new AgentTestRunController(
			mock<SafeTestingFlagGate>(),
			sessions,
			commitService,
			mock<Publisher>(),
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);

		const first = await controller.commitHeldActions(
			req,
			mock<Response>(),
			'project-1',
			'agent-1',
			{
				testChatId: 'chat-1',
				executionId: 'exec-1',
				actionIds: ['tc-1'],
			},
		);
		expect(Date.parse(first.committedAt)).not.toBeNaN();
		expect(first.results).toEqual([{ actionId: 'tc-1', toolName: 'send_slack', status: 'done' }]);
		expect(realHandler).toHaveBeenCalledTimes(1);
		expect(realHandler).toHaveBeenCalledWith(
			{ channel: '#general', text: 'Hi' },
			expect.objectContaining({ toolCallId: 'tc-1', toolName: 'send_slack', runId: 'exec-1' }),
		);

		const second = await controller.commitHeldActions(
			req,
			mock<Response>(),
			'project-1',
			'agent-1',
			{
				testChatId: 'chat-1',
				actionIds: ['tc-1'],
			},
		);
		expect(second.results).toEqual([
			{ actionId: 'tc-1', toolName: 'send_slack', status: 'already_committed' },
		]);
		expect(realHandler).toHaveBeenCalledTimes(1);
	});

	it('resets the simulation world of the chat in the request body on every main', async () => {
		const sessions = mock<SimulationSessionService>();
		const publisher = mock<Publisher>();
		const controller = new AgentTestRunController(
			mock<SafeTestingFlagGate>(),
			sessions,
			mock<HeldActionCommitService>(),
			publisher,
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);
		const payload = AgentTestRunResetDto.parse({ sessionId: ' session-42 ' });
		const chat = {
			userId: 'user-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			testChatId: 'session-42',
		};

		await expect(
			controller.resetTestRun(req, mock<Response>(), 'project-1', 'agent-1', payload),
		).resolves.toEqual({ reset: true });
		// The saved world goes once, so no main restores it after the reset.
		expect(sessions.clearSavedWorld).toHaveBeenCalledWith(chat);
		expect(sessions.resetForTestChat).toHaveBeenCalledWith(chat);
		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'reset-agent-test-run',
			payload: chat,
		});
	});

	it('still resets the local world when the relay to other mains fails', async () => {
		const sessions = mock<SimulationSessionService>();
		const publisher = mock<Publisher>();
		publisher.publishCommand.mockRejectedValue(new Error('redis down'));
		const logger = mock<Logger>();
		const controller = new AgentTestRunController(
			mock<SafeTestingFlagGate>(),
			sessions,
			mock<HeldActionCommitService>(),
			publisher,
			logger,
			mock<TestWorldNodeParametersService>(),
		);

		await expect(
			controller.resetTestRun(
				req,
				mock<Response>(),
				'project-1',
				'agent-1',
				AgentTestRunResetDto.parse({ sessionId: 'session-42' }),
			),
		).resolves.toEqual({ reset: true });
		expect(sessions.resetForTestChat).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'[SafeTesting] Failed to relay a test run reset',
			expect.objectContaining({ error: 'redis down' }),
		);
	});

	it.each([{}, { sessionId: '   ' }, { sessionId: 42 }])(
		'rejects a reset body without a chat (%j)',
		(body) => {
			expect(AgentTestRunResetDto.safeParse(body).success).toBe(false);
		},
	);

	it('returns 404 on reset while the flag is off', async () => {
		const sessions = mock<SimulationSessionService>();
		const publisher = mock<Publisher>();
		const flagGate = mock<SafeTestingFlagGate>();
		flagGate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));
		const controller = new AgentTestRunController(
			flagGate,
			sessions,
			mock<HeldActionCommitService>(),
			publisher,
			mock<Logger>(),
			mock<TestWorldNodeParametersService>(),
		);

		await expect(
			controller.resetTestRun(
				req,
				mock<Response>(),
				'project-1',
				'agent-1',
				AgentTestRunResetDto.parse({ sessionId: 'session-42' }),
			),
		).rejects.toThrow(NotFoundError);
		expect(sessions.resetForTestChat).not.toHaveBeenCalled();
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});
});
