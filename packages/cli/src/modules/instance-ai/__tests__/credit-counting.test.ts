import type { Mock } from 'vitest';
import type { Thread } from '@n8n/agents';
import type { User } from '@n8n/db';
import type { BuilderUsageItem } from '@n8n/instance-ai';

import { InstanceAiCreditService } from '../instance-ai-credit.service';
import type { InstanceAiThreadRepository } from '../repositories/instance-ai-thread.repository';

// Skip the real backoff sleeps so retry tests run instantly.
vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createService(deps: {
	threadRepo: Partial<InstanceAiThreadRepository>;
	aiService: { isProxyEnabled: Mock; getClient: Mock };
	push: { sendToUsers: Mock };
	telemetry: { track: Mock };
}) {
	const scopedLogger = { warn: vi.fn(), debug: vi.fn() };
	const logger = { scoped: vi.fn().mockReturnValue(scopedLogger) };
	return new InstanceAiCreditService(
		logger as never,
		deps.aiService as never,
		deps.telemetry as never,
		{ instanceId: 'inst-1' } as never,
		deps.push as never,
		deps.threadRepo as never,
	);
}

function claimedRunIds(service: InstanceAiCreditService) {
	return (service as unknown as { claimedRunIds: Set<string> }).claimedRunIds;
}

function createMockThreadRepo(
	thread?: { id: string; resourceId?: string; metadata: Record<string, unknown> | null } | null,
) {
	let current: Thread | null = thread
		? {
				id: thread.id,
				resourceId: thread.resourceId ?? 'user-1',
				metadata: thread.metadata ?? undefined,
				createdAt: new Date(),
				updatedAt: new Date(),
			}
		: null;
	return {
		updateThread: vi.fn<InstanceAiThreadRepository['updateThread']>(async ({ update }) => {
			if (!current) return null;
			const patch = update(structuredClone(current));
			if (patch) current = { ...current, ...patch };
			return await Promise.resolve(current);
		}),
		getCurrent: () => current,
	};
}

function createMockAiService(
	opts: {
		proxyEnabled?: boolean;
		claimResult?: unknown;
		claimError?: Error;
		failuresBeforeSuccess?: number;
	} = {},
) {
	const {
		proxyEnabled = true,
		claimResult = { delta: 0.5, creditsClaimed: 5.5, creditsQuota: 100 },
		claimError,
		failuresBeforeSuccess = 0,
	} = opts;
	let markInstanceAiTokenUsage: Mock;
	if (claimError) {
		markInstanceAiTokenUsage = vi.fn().mockRejectedValue(claimError);
	} else if (failuresBeforeSuccess > 0) {
		let calls = 0;
		markInstanceAiTokenUsage = vi.fn().mockImplementation(async () => {
			calls += 1;
			if (calls <= failuresBeforeSuccess) throw new Error('transient');
			return claimResult;
		});
	} else {
		markInstanceAiTokenUsage = vi.fn().mockResolvedValue(claimResult);
	}
	const getInstanceAiApiProxyToken = vi
		.fn()
		.mockResolvedValue({ tokenType: 'Bearer', accessToken: 'ia-tok' });
	return {
		isProxyEnabled: vi.fn().mockReturnValue(proxyEnabled),
		getClient: vi.fn().mockResolvedValue({
			getInstanceAiApiProxyToken,
			markInstanceAiTokenUsage,
		}),
		__markInstanceAiTokenUsage: markInstanceAiTokenUsage,
		__getInstanceAiApiProxyToken: getInstanceAiApiProxyToken,
	};
}

const fakeUser = { id: 'user-1' } as User;
const usage: BuilderUsageItem[] = [
	{
		type: 'llmTokens',
		model: 'anthropic/claude-sonnet-4-6',
		uncachedInput: 1500,
		cacheRead: 0,
		cacheWrite: 0,
		output: 0,
	},
];

async function callClaim(
	service: InstanceAiCreditService,
	args: {
		threadId?: string;
		dedupeId?: string;
		usage?: BuilderUsageItem[];
		status?: 'completed' | 'cancelled' | 'errored';
		source?: 'chat' | 'self_healing';
		taskId?: string;
	} = {},
) {
	return await service.claimRunUsage(
		fakeUser,
		args.threadId ?? 't1',
		args.dedupeId ?? 'run-1',
		args.usage ?? usage,
		args.status ?? 'completed',
		args.source,
		args.taskId,
	);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('claimRunUsage', () => {
	it('returns the measured delta without sending internal thread fields to the browser', async () => {
		const threadRepo = createMockThreadRepo({
			id: 'internal-thread',
			resourceId: 'ia-self-healing:user-1',
			metadata: { creditsUsed: 2 },
		});
		const push = { sendToUsers: vi.fn() };
		const service = createService({
			threadRepo,
			aiService: createMockAiService(),
			push,
			telemetry: { track: vi.fn() },
		});

		expect(await callClaim(service, { threadId: 'internal-thread' })).toBe(0.5);
		expect(threadRepo.getCurrent()?.metadata?.creditsUsed).toBe(2.5);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'updateInstanceAiCredits',
				data: { creditsClaimed: 5.5, creditsQuota: 100 },
			},
			['user-1'],
		);
	});

	it('claims token usage and accumulates the delta into thread metadata', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: { creditsUsed: 2 } });
		const ai = createMockAiService({
			claimResult: { delta: 0.5, creditsClaimed: 5.5, creditsQuota: 100 },
		});
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const delta = await callClaim(service);

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
			{ id: 'user-1' },
			{ Authorization: 'Bearer ia-tok' },
			{ dedupeId: 'run-1', usage, threadId: 't1' },
		);
		expect(threadRepo.getCurrent()).toEqual(
			expect.objectContaining({ metadata: expect.objectContaining({ creditsUsed: 2.5 }) }),
		);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'updateInstanceAiCredits',
				data: {
					creditsQuota: 100,
					creditsClaimed: 5.5,
					creditsPerThread: { threadId: 't1', totalCreditsUsed: 2.5 },
				},
			}),
			['user-1'],
		);
		expect(delta).toBe(0.5);
	});

	it('names the background task that used the credits', async () => {
		const telemetry = { track: vi.fn() };
		const service = createService({
			threadRepo: createMockThreadRepo({ id: 't1', metadata: {} }),
			aiService: createMockAiService(),
			push: { sendToUsers: vi.fn() },
			telemetry,
		});

		await callClaim(service, { taskId: 'job-1' });
		await callClaim(service, { dedupeId: 'run-2' });

		const [withTask, withoutTask] = telemetry.track.mock.calls.map(([, properties]) => properties);
		expect(withTask).toMatchObject({ task_id: 'job-1' });
		expect(withoutTask).not.toHaveProperty('task_id');
	});

	it('labels successful self-healing credit claims', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		expect(await callClaim(service, { status: 'completed', source: 'self_healing' })).toBe(0.5);
		expect(push.sendToUsers).toHaveBeenCalledExactlyOnceWith(
			{ type: 'updateInstanceAiCredits', data: { creditsQuota: 100, creditsClaimed: 5.5 } },
			['user-1'],
		);
		expect(threadRepo.updateThread).not.toHaveBeenCalled();

		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({
				instance_id: 'inst-1',
				user_id: 'user-1',
				thread_id: 't1',
				agent_run_id: 'run-1',
				status: 'completed',
				source: 'self_healing',
				success: true,
				credits_used: 0.5,
			}),
		);
	});

	it('claims self-healing usage with the self-healing billing user ID', async () => {
		const ai = createMockAiService();
		const service = createService({
			threadRepo: createMockThreadRepo({ id: 't1', metadata: {} }),
			aiService: ai,
			push: { sendToUsers: vi.fn() },
			telemetry: { track: vi.fn() },
		});

		await callClaim(service, { source: 'self_healing' });

		expect(ai.__getInstanceAiApiProxyToken).toHaveBeenCalledWith(
			{ id: 'self_healing' },
			expect.anything(),
		);
		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
			{ id: 'self_healing' },
			expect.anything(),
			expect.anything(),
		);
	});

	it('claims chat usage with the ID of the user', async () => {
		const ai = createMockAiService();
		const service = createService({
			threadRepo: createMockThreadRepo({ id: 't1', metadata: {} }),
			aiService: ai,
			push: { sendToUsers: vi.fn() },
			telemetry: { track: vi.fn() },
		});

		await callClaim(service);

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
			{ id: 'user-1' },
			expect.anything(),
			expect.anything(),
		);
	});

	it('bills on a cancelled run and records the status', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { status: 'cancelled' });

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ status: 'cancelled', success: true }),
		);
	});

	it('is idempotent per dedupeId within the process', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { dedupeId: 'run-1' });
		await callClaim(service, { dedupeId: 'run-1' });

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledTimes(1);
	});

	it('caps the in-memory dedup guard, evicting the oldest run ids', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const cap = InstanceAiCreditService.CLAIM_DEDUPE_CACHE_SIZE;
		for (let i = 0; i < cap + 5; i++) {
			await callClaim(service, { dedupeId: `run-${i}` });
		}

		const ids = claimedRunIds(service);
		expect(ids.size).toBe(cap);
		expect(ids.has('run-0')).toBe(false); // oldest evicted
		expect(ids.has(`run-${cap + 4}`)).toBe(true); // most recent retained
	});

	it('releases the in-memory lock when the claim ultimately fails', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({ claimError: new Error('network') });
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { dedupeId: 'run-1' });

		// Lock released so a later invocation can re-attempt the claim.
		expect(claimedRunIds(service).has('run-1')).toBe(false);
	});

	it('retries a transient claim failure and succeeds on a later attempt', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({
			failuresBeforeSuccess: 1,
			claimResult: { delta: 0.5, creditsClaimed: 5.5, creditsQuota: 100 },
		});
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const delta = await callClaim(service);

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledTimes(2);
		expect(delta).toBe(0.5);
		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ success: true, source: 'chat' }),
		);
	});

	it('gives up after the maximum number of attempts', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({ claimError: new Error('network') });
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const delta = await callClaim(service);

		expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledTimes(3);
		expect(delta).toBeUndefined();
		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ success: false, source: 'chat' }),
		);
		expect(push.sendToUsers).not.toHaveBeenCalled();
	});

	it('keeps the claim successful when persisting the thread total fails', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: { creditsUsed: 2 } });
		threadRepo.updateThread.mockRejectedValueOnce(new Error('db down'));
		const ai = createMockAiService({
			claimResult: { delta: 0.5, creditsClaimed: 5.5, creditsQuota: 100 },
		});
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const delta = await callClaim(service);

		// The authoritative claim succeeded, so the delta and lock are retained.
		expect(delta).toBe(0.5);
		expect(claimedRunIds(service).has('run-1')).toBe(true);
		// Instance-level credits still update, but the per-thread total is omitted.
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'updateInstanceAiCredits',
				data: { creditsQuota: 100, creditsClaimed: 5.5 },
			},
			['user-1'],
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ success: true }),
		);
		expect(telemetry.track).not.toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ success: false }),
		);
	});

	it('labels failed self-healing credit claims', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({ claimError: new Error('network') });
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { source: 'self_healing' });

		expect(telemetry.track).toHaveBeenCalledWith(
			'Builder credits claimed',
			expect.objectContaining({ success: false, source: 'self_healing' }),
		);
		expect(push.sendToUsers).not.toHaveBeenCalled();
	});

	it('does nothing when the usage array is empty', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { usage: [] });

		expect(ai.getClient).not.toHaveBeenCalled();
		expect(push.sendToUsers).not.toHaveBeenCalled();
	});

	it('does not charge an errored segment with no billable usage', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService();
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service, { usage: [], status: 'errored' });

		expect(ai.getClient).not.toHaveBeenCalled();
		expect(ai.__getInstanceAiApiProxyToken).not.toHaveBeenCalled();
		expect(ai.__markInstanceAiTokenUsage).not.toHaveBeenCalled();
		expect(threadRepo.updateThread).not.toHaveBeenCalled();
		expect(push.sendToUsers).not.toHaveBeenCalled();
		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('does nothing when the proxy is disabled', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({ proxyEnabled: false });
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		await callClaim(service);

		expect(ai.getClient).not.toHaveBeenCalled();
	});

	it('ignores a malformed claim response with a non-numeric delta', async () => {
		const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
		const ai = createMockAiService({ claimResult: { creditsClaimed: 5, creditsQuota: 100 } });
		const push = { sendToUsers: vi.fn() };
		const telemetry = { track: vi.fn() };

		const service = createService({ threadRepo, aiService: ai, push, telemetry });
		const result = await callClaim(service);

		expect(threadRepo.updateThread).not.toHaveBeenCalled();
		expect(push.sendToUsers).not.toHaveBeenCalled();
		expect(result).toBeUndefined();
	});

	describe('User exhausted assistant quota', () => {
		it('fires once when usage crosses from under to over quota', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			// claimedCount 100 >= quota 100, and was under before (100 - 0.5 = 99.5 < 100)
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 100, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			await callClaim(service);

			expect(telemetry.track).toHaveBeenCalledWith('User exhausted assistant quota', {
				instance_id: 'inst-1',
				user_id: 'user-1',
			});
		});

		it('notifies listeners once when usage crosses quota', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 100, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };
			const onExhausted = vi.fn();

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			service.onQuotaExhausted(onExhausted);
			await callClaim(service);

			expect(onExhausted).toHaveBeenCalledTimes(1);
			expect(onExhausted).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }));
		});

		it('does not notify listeners when the balance was already exhausted', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 120, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };
			const onExhausted = vi.fn();

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			service.onQuotaExhausted(onExhausted);
			await callClaim(service);

			expect(onExhausted).not.toHaveBeenCalled();
		});

		it('does not notify listeners when the balance stays under quota', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 10, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };
			const onExhausted = vi.fn();

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			service.onQuotaExhausted(onExhausted);
			await callClaim(service);

			expect(onExhausted).not.toHaveBeenCalled();
		});

		it('still records the claim when a listener throws', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 100, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			service.onQuotaExhausted(() => {
				throw new Error('stop failed');
			});

			await expect(callClaim(service)).resolves.toBe(0.5);
		});

		it('does not fire when already over quota before this claim', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			// was already over: 120 - 0.5 = 119.5 >= 100
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 120, creditsQuota: 100 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			await callClaim(service);

			expect(telemetry.track).not.toHaveBeenCalledWith(
				'User exhausted assistant quota',
				expect.anything(),
			);
		});
	});

	describe('instance-ai pool', () => {
		it('always mints and claims against the instance-ai pool, forwarding threadId', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			const ai = createMockAiService();
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };

			const service = createService({ threadRepo, aiService: ai, push, telemetry });
			await callClaim(service, { threadId: 'thread-9', dedupeId: 'run-1' });

			expect(ai.__getInstanceAiApiProxyToken).toHaveBeenCalledTimes(1);
			// The threadId in scope is forwarded into the IA claim payload so the
			// service can attach it to the claim telemetry.
			expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
				{ id: 'user-1' },
				{ Authorization: 'Bearer ia-tok' },
				{ dedupeId: 'run-1', usage, threadId: 'thread-9' },
			);
		});
	});

	describe('invalid quota', () => {
		it('throws when the proxy returns a negative credits quota', async () => {
			const threadRepo = createMockThreadRepo({ id: 't1', metadata: {} });
			// A negative quota (e.g. UNLIMITED_CREDITS -1) is never valid in the billing
			// path — the proxy is enabled here, so a real quota is always expected.
			const ai = createMockAiService({
				claimResult: { delta: 0.5, creditsClaimed: 5.5, creditsQuota: -1 },
			});
			const push = { sendToUsers: vi.fn() };
			const telemetry = { track: vi.fn() };

			const service = createService({ threadRepo, aiService: ai, push, telemetry });

			await expect(callClaim(service)).rejects.toThrow();
			// The bad quota is surfaced before any best-effort display work runs.
			expect(push.sendToUsers).not.toHaveBeenCalled();
		});
	});
});

describe('claimRunUsage on a thread without a current Assistant thread row', () => {
	function setup(agentTotal: number | undefined) {
		const threadRepo = createMockThreadRepo(null);
		const push = { sendToUsers: vi.fn() };
		const service = createService({
			threadRepo,
			aiService: createMockAiService(),
			push,
			telemetry: { track: vi.fn() },
		});
		const logger = (service as unknown as { logger: { warn: Mock } }).logger;
		const agentThreadCredits = {
			addCredits: vi.fn(async () => agentTotal),
		};
		return { service, push, logger, agentThreadCredits };
	}

	it('adds the claim to the Assistant agent thread and pushes its total', async () => {
		const { service, push, agentThreadCredits } = setup(3.5);
		service.useAgentThreadCredits(agentThreadCredits);

		expect(await callClaim(service, { threadId: 'agent-thread' })).toBe(0.5);
		expect(agentThreadCredits.addCredits).toHaveBeenCalledWith(fakeUser, 'agent-thread', 0.5);
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{
				type: 'updateInstanceAiCredits',
				data: {
					creditsQuota: 100,
					creditsClaimed: 5.5,
					creditsPerThread: { threadId: 'agent-thread', totalCreditsUsed: 3.5 },
				},
			},
			['user-1'],
		);
	});

	it('logs when no thread takes the total', async () => {
		const { service, push, logger, agentThreadCredits } = setup(undefined);
		service.useAgentThreadCredits(agentThreadCredits);

		expect(await callClaim(service, { threadId: 'missing' })).toBe(0.5);
		expect(logger.warn).toHaveBeenCalledWith('No thread took the Instance AI credit total', {
			threadId: 'missing',
		});
		expect(push.sendToUsers).toHaveBeenCalledWith(
			{ type: 'updateInstanceAiCredits', data: { creditsQuota: 100, creditsClaimed: 5.5 } },
			['user-1'],
		);
	});
});

describe('side-call usage', () => {
	function setup(aiService = createMockAiService()) {
		const service = createService({
			threadRepo: createMockThreadRepo({ id: 't1', metadata: {} }),
			aiService,
			push: { sendToUsers: vi.fn() },
			telemetry: { track: vi.fn() },
		});
		return { service, ai: aiService };
	}

	const call = {
		model: 'anthropic/claude-haiku-5-5',
		usage: { promptTokens: 2000, completionTokens: 500, totalTokens: 2500 },
	};
	const report = {
		...call,
		helper: 'verification-simulation-fixtures',
		reportId: 'report-1',
	};
	const tokenItem = expect.objectContaining({
		type: 'llmTokens',
		model: 'anthropic/claude-haiku-5-5',
	});

	describe('claimSideCallUsage', () => {
		it('claims the converted call under the given dedupe key and returns the credits', async () => {
			const { service, ai } = setup();

			await expect(
				service.claimSideCallUsage(fakeUser, 't1', 'run-1:title:report-1', call),
			).resolves.toBe(0.5);

			expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
				{ id: 'user-1' },
				{ Authorization: 'Bearer ia-tok' },
				{ dedupeId: 'run-1:title:report-1', usage: [tokenItem], threadId: 't1' },
			);
		});

		it('skips the claim when the call used no tokens', async () => {
			const { service, ai } = setup();

			await service.claimSideCallUsage(fakeUser, 't1', 'run-1:title:report-1', {
				model: call.model,
				usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
			});

			expect(ai.__markInstanceAiTokenUsage).not.toHaveBeenCalled();
		});

		it('never throws when the claim fails', async () => {
			const { service } = setup(
				createMockAiService({
					claimResult: { delta: 0.5, creditsClaimed: 5.5, creditsQuota: -1 },
				}),
			);

			await expect(
				service.claimSideCallUsage(fakeUser, 't1', 'run-1:title:report-1', call),
			).resolves.toBeUndefined();
		});
	});

	describe('helper calls', () => {
		it('claims each helper call under its own dedupe key', async () => {
			const { service, ai } = setup();

			await service.helperUsageClaimer(fakeUser, 't1', 'run-1')(report);

			expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
				{ id: 'user-1' },
				expect.anything(),
				{
					dedupeId: 'run-1:helper:verification-simulation-fixtures:report-1',
					usage: [tokenItem],
					threadId: 't1',
				},
			);
		});

		it('bills self-healing helper calls apart from the user and returns the credits', async () => {
			const { service, ai } = setup();

			await expect(
				service.claimHelperUsage(fakeUser, 't1', 'run-1', report, 'self_healing'),
			).resolves.toBe(0.5);
			expect(ai.__markInstanceAiTokenUsage).toHaveBeenCalledWith(
				{ id: 'self_healing' },
				expect.anything(),
				expect.anything(),
			);
		});
	});
});
