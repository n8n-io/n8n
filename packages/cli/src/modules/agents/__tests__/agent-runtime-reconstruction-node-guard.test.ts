import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { AgentRuntimeReconstructionService } from '../agent-runtime-reconstruction.service';
import { SafeTestingFlagGate } from '../simulation/safe-testing-flag-gate';

const mocks = vi.hoisted(() => ({
	resolveNodeTool: vi.fn(async (..._args: unknown[]) => ({ name: 'tool' })),
}));

vi.mock('../tools/node-tool-factory', () => ({ resolveNodeTool: mocks.resolveNodeTool }));
vi.mock('@/utils/ai-proxy-fetch', () => ({
	createAiProxyFetch: vi.fn(() => vi.fn()),
	createAiMcpFetch: vi.fn(() => vi.fn()),
	createWebSearchFetch: vi.fn(() => vi.fn()),
}));

type Resolver = (ref: unknown) => Promise<unknown>;

const makeService = () => {
	const service = Object.create(AgentRuntimeReconstructionService.prototype) as Record<
		string,
		unknown
	>;
	service.ephemeralNodeExecutor = {};
	service.outboundHttp = {};
	service.sharedPersonalCredentialsFlagGate = { isEnabled: async () => true };
	return service as any;
};

const makeResolver = async (options: Record<string, unknown>): Promise<Resolver> =>
	await makeService().createRuntimeToolResolver(
		{
			credentialProvider: {},
			projectId: 'p1',
			memoryOwnerAgentId: 'agent-1',
			runtimeProfile: 'full',
			config: {},
			...options,
		},
		false,
		[],
	);

const nodeRef = { type: 'node', name: 'gmail', node: { nodeType: 'n8n-nodes-base.gmail' } };

const guardModelOf = async (options: Record<string, unknown>) => {
	await (await makeResolver(options))(nodeRef);
	return (mocks.resolveNodeTool.mock.calls[0][1] as { guardModel?: unknown }).guardModel;
};

describe('AgentRuntimeReconstructionService node guard wiring', () => {
	beforeEach(() => vi.clearAllMocks());

	afterEach(() => vi.unstubAllEnvs());

	describe('when safe testing is on in a test chat', () => {
		it('should give node tools the model of the agent', async () => {
			const guardModel = await guardModelOf({
				runType: 'test',
				previewChat: true,
				safeTestingEnabled: true,
			});

			expect(guardModel).toEqual({ resolve: expect.any(Function), fetch: expect.any(Function) });
		});
	});

	describe('when the guard is off', () => {
		it('should not guard node tools when safe testing is off', async () => {
			expect(
				await guardModelOf({ runType: 'test', previewChat: true, safeTestingEnabled: false }),
			).toBeUndefined();
		});

		it('should not guard node tools when only MCP_GUARD_HYDRATION is set', async () => {
			vi.stubEnv('MCP_GUARD_HYDRATION', 'plan');

			expect(await guardModelOf({ runType: 'test', previewChat: true })).toBeUndefined();
		});

		it('should not guard node tools of a test run outside the preview chat', async () => {
			expect(await guardModelOf({ runType: 'test', safeTestingEnabled: true })).toBeUndefined();
		});

		it('should not guard node tools of a production run', async () => {
			expect(
				await guardModelOf({ runType: 'production', previewChat: true, safeTestingEnabled: true }),
			).toBeUndefined();
		});

		it('should not guard node tools of an evaluation run that sets its own tool data', async () => {
			expect(
				await guardModelOf({
					runType: 'test',
					previewChat: true,
					safeTestingEnabled: true,
					instrumentation: { configureToolAdditionalData: vi.fn() },
				}),
			).toBeUndefined();
		});

		it('should not guard node tools of an evaluation run with its own MCP fetch', async () => {
			expect(
				await guardModelOf({
					runType: 'test',
					previewChat: true,
					safeTestingEnabled: true,
					instrumentation: { mcpFetch: vi.fn() },
				}),
			).toBeUndefined();
		});
	});
});

describe('AgentRuntimeReconstructionService safe testing flag', () => {
	const user = mock<User>({ id: 'user-1' });
	const flagGate = mock<SafeTestingFlagGate>();

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(SafeTestingFlagGate, flagGate);
	});

	const resolve = async (options: Record<string, unknown>): Promise<boolean> =>
		await makeService().isSafeTestingEnabled(options);

	it.each([true, false])(
		'should follow the PostHog flag of the user in the preview chat (%s)',
		async (enabled) => {
			flagGate.isEnabled.mockResolvedValue(enabled);

			expect(await resolve({ runType: 'test', previewChat: true, user })).toBe(enabled);
			expect(flagGate.isEnabled).toHaveBeenCalledWith(user);
		},
	);

	it.each([
		['a production run', { runType: 'production', previewChat: true, user }],
		['a test run outside the preview chat', { runType: 'test', user }],
		['a run without a user', { runType: 'test', previewChat: true }],
	])('should not read the flag for %s', async (_name, options) => {
		flagGate.isEnabled.mockResolvedValue(true);

		expect(await resolve(options)).toBe(false);
		expect(flagGate.isEnabled).not.toHaveBeenCalled();
	});
});
