import {
	AGENT_SAFE_TESTING_FLAG,
	AGENT_SAFE_TESTING_TEST_VARIANT,
	type AgentJsonConfig,
} from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AgentUserReply } from '@n8n/instance-ai/simulated-user';
import { NotFoundError } from '@n8n/errors';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { GoldCaseConversationRunner } from '@/modules/agent-evals/gold-case/gold-case-conversation.service';
import { GoldCaseService } from '@/modules/agent-evals/gold-case/gold-case.service';
import { SPEND_CAP_USED_UP } from '@/modules/agent-evals/model-comparison/constants';
import { ModelComparisonFlagGate } from '@/modules/agent-evals/model-comparison-flag-gate';
import { QualityCheckScheduleService } from '@/modules/agent-evals/quality-check/quality-check-schedule.service';
import { QualityCheckTaskHandler } from '@/modules/agent-evals/quality-check/quality-check-task-handler';
import { QualityCheckScheduleRepository } from '@/modules/agent-evals/repositories/quality-check-schedule.repository';
import { ModelComparisonService } from '@/modules/agent-evals/model-comparison/model-comparison.service';
import { ModelComparisonRunner } from '@/modules/agent-evals/model-comparison/model-comparison-runner.service';
import { ModelComparisonRecordingRepository } from '@/modules/agent-evals/repositories/model-comparison-recording.repository';
import { ModelComparisonRunRepository } from '@/modules/agent-evals/repositories/model-comparison-run.repository';
import { ModelComparisonRepository } from '@/modules/agent-evals/repositories/model-comparison.repository';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { AgentRuntimeReconstructionService } from '@/modules/agents/agent-runtime-reconstruction.service';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { createAgent } from '../shared/db/agents';
import { saveCredential } from '../shared/db/credentials';
import { createOwner } from '../shared/db/users';
import { initCredentialsTypes, setupTestServer } from '../shared/utils';
import { plainReply, streamedReply } from './scripted-openai';

/**
 * A full model comparison on the real runner, orchestrator, goal check and database. Two things are
 * scripted: the model (a fake `fetch` with the OpenAI Responses stream, for the agent and for the
 * goal check) and the simulated user. No guarded tool runs, so the gym is not needed.
 */

const modelRequests: Array<{ model?: string }> = [];
let streamedCalls = 0;
// When set, the first streamed model call waits for it. A test uses it to cancel a run in flight.
let streamedGate: Promise<void> | undefined;

const GOAL_CHECK_MARKER = 'You are checking a conversation between a user and an AI assistant';

const GOAL_CHECK_REPLY = JSON.stringify({
	goal: 'Learn which tasks are open.',
	verdict: 'achieved',
	reason: 'The agent answered.',
});

async function scriptedFetch(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const raw = typeof init?.body === 'string' ? init.body : '{}';
	const body = jsonParse<{ stream?: boolean; model?: string }>(raw);
	// The goal check asks in the format of its own call. The agent never sends this sentence.
	if (raw.includes(GOAL_CHECK_MARKER)) {
		return body.stream ? streamedReply(GOAL_CHECK_REPLY) : plainReply(GOAL_CHECK_REPLY);
	}
	// The other calls that do not stream are thread titles.
	if (!body.stream) return plainReply('Scripted title');
	modelRequests.push({ model: body.model });
	const index = streamedCalls++;
	if (index === 0 && streamedGate) await streamedGate;
	return streamedReply('You have two open tasks.');
}

// The agent reaches its model through the AI proxy fetch.
vi.mock('@/utils/ai-proxy-fetch', async (importOriginal) => {
	const original = await importOriginal<typeof import('@/utils/ai-proxy-fetch')>();
	return { ...original, createAiProxyFetch: () => scriptedFetch };
});

vi.mock('@n8n/instance-ai/simulated-user', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/instance-ai/simulated-user')>();
	return {
		...original,
		createAgentUserProxy: () => ({
			nextMessage: async (): Promise<AgentUserReply> => ({ kind: 'done' }),
		}),
	};
});

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	// The goal check builds its model client with the global fetch, so script that path too.
	const realFetch = globalThis.fetch;
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
		/api\.openai\.com/.test(input instanceof Request ? input.url : String(input))
			? await scriptedFetch(input, init)
			: await realFetch(input, init),
	);
});

afterAll(() => {
	vi.unstubAllGlobals();
});

setupTestServer({ endpointGroups: ['ai'] });

describe('model comparison on the real agent runtime', () => {
	beforeAll(async () => {
		await initCredentialsTypes();
	});

	beforeEach(() => {
		modelRequests.length = 0;
		streamedCalls = 0;
		streamedGate = undefined;
		// The safe testing flag turns the MCP guard on, and a comparison needs the guard.
		// The test server mocks the PostHog client, so the flag is set on the mock.
		setSafeTesting(true);
	});

	const setSafeTesting = (enabled: boolean) => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue(
			enabled ? { [AGENT_SAFE_TESTING_FLAG]: AGENT_SAFE_TESTING_TEST_VARIANT } : {},
		);
	};

	async function createAgentWithGoldCase() {
		const owner = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const credential = await saveCredential(
			{ name: 'OpenAI', type: 'openAiApi', data: { apiKey: 'sk-test-scripted' } },
			{ project, role: 'credential:owner' },
		);
		const schema: AgentJsonConfig = {
			name: 'Comparison test agent',
			model: 'openai/gpt-4o-mini',
			credential: credential.id,
			instructions: 'Answer the user in one short sentence.',
			memory: { enabled: true, storage: 'n8n' },
		};
		const agent = await createAgent({
			id: randomUUID(),
			name: schema.name,
			projectId: project.id,
			schema: storedAgentConfig(schema),
			versionId: randomUUID(),
		});

		// A real session for the gold case: one replay-style conversation of the agent.
		const original = await Container.get(GoldCaseConversationRunner).run(
			{ goal: 'Learn which tasks are open.', userMessages: ['How many tasks are open?'] },
			{ agentId: agent.id, projectId: project.id, user: owner },
		);
		await Container.get(GoldCaseService).setState(
			owner,
			project.id,
			agent.id,
			original.sessionId,
			'gold',
		);
		const [goldCase] = await Container.get(GoldCaseService).list(owner, project.id, agent.id);
		modelRequests.length = 0;
		streamedCalls = 0;
		return { owner, project, agent, credential, goldCase };
	}

	const waitForEnd = async (agentId: string, id: string) =>
		await vi.waitFor(
			async () => {
				const row = await Container.get(ModelComparisonRepository).find(agentId, id);
				expect(row && ['completed', 'failed', 'cancelled'].includes(row.status)).toBe(true);
			},
			{ timeout: 90_000, interval: 250 },
		);

	it('replays a gold case on the baseline and a candidate and builds the report', async () => {
		const { owner, project, agent, credential, goldCase } = await createAgentWithGoldCase();

		const { id } = await Container.get(ModelComparisonRunner).start(owner, project.id, agent.id, {
			models: [{ model: 'openai/gpt-4o', credential: credential.id }],
			repeats: 2,
		});
		await waitForEnd(agent.id, id);

		const comparison = await Container.get(ModelComparisonRepository).find(agent.id, id);
		expect(comparison?.status).toBe('completed');
		// The replay sessions are real sessions and show in the Sessions list, so they carry a label.
		const listed = await Container.get(AgentExecutionService).getThreads(
			project.id,
			agent.id,
			owner.id,
			100,
			undefined,
			{},
		);
		const replayTitles = listed.threads
			.filter((thread) => thread.title?.startsWith('Replay: '))
			.map((thread) => thread.title)
			.sort();
		expect(replayTitles).toEqual([
			'Replay: openai/gpt-4o #1',
			'Replay: openai/gpt-4o #2',
			'Replay: openai/gpt-4o-mini #1',
			'Replay: openai/gpt-4o-mini #2',
		]);
		const runs = await Container.get(ModelComparisonRunRepository).listByComparison(id);
		expect(runs).toHaveLength(4);
		expect(runs.filter((run) => run.isBaseline)).toHaveLength(2);
		for (const run of runs) {
			expect(run).toMatchObject({ status: 'completed', verdict: 'achieved', turns: 1 });
			expect(run.sessionId).toEqual(expect.any(String));
		}
		// The candidate runs used the override and the baseline runs used the saved model.
		expect(modelRequests.map((request) => request.model).sort()).toEqual([
			'gpt-4o',
			'gpt-4o',
			'gpt-4o-mini',
			'gpt-4o-mini',
		]);
		// The first baseline run saved a recording row (it has no reads, as no guarded tool ran).
		expect(
			await Container.get(ModelComparisonRecordingRepository).load({
				comparisonId: id,
				goldCaseId: goldCase.id,
			}),
		).toEqual([]);

		const report = await Container.get(ModelComparisonService).get(owner, project.id, agent.id, id);
		expect(report.models.map((model) => model.runs)).toEqual([2, 2]);
		expect(report.models.map((model) => model.achieved)).toEqual([2, 2]);
		expect(report.cases).toHaveLength(1);
		// The owner can open the original session, so the report shows its title.
		expect(report.cases[0].caseTitle).not.toBe('');

		await Container.get(ModelComparisonService).remove(project.id, agent.id, id);
		expect(await Container.get(ModelComparisonRunRepository).listByComparison(id)).toEqual([]);
		expect(
			await Container.get(ModelComparisonRecordingRepository).load({
				comparisonId: id,
				goldCaseId: goldCase.id,
			}),
		).toBeUndefined();
	}, 180_000);

	it('does not start when safe testing is off, and writes nothing', async () => {
		const { owner, project, agent, credential } = await createAgentWithGoldCase();
		setSafeTesting(false);

		await expect(
			Container.get(ModelComparisonRunner).start(owner, project.id, agent.id, {
				models: [{ model: 'openai/gpt-4o', credential: credential.id }],
			}),
		).rejects.toThrow(/safe testing/);

		expect(await Container.get(ModelComparisonRepository).listByAgent(agent.id)).toEqual([]);
	}, 180_000);

	it('keeps the MCP guard on for every replay when the flag lookup fails after the plan', async () => {
		const { owner, project, agent, credential } = await createAgentWithGoldCase();
		// The plan gets the test variant. Each later lookup gets no flags, as when a PostHog request fails.
		setSafeTesting(false);
		vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValueOnce({
			[AGENT_SAFE_TESTING_FLAG]: AGENT_SAFE_TESTING_TEST_VARIANT,
		});
		const reconstruct = vi.spyOn(
			Container.get(AgentRuntimeReconstructionService),
			'reconstructFromAgentEntity',
		);

		const { id } = await Container.get(ModelComparisonRunner).start(owner, project.id, agent.id, {
			models: [{ model: 'openai/gpt-4o', credential: credential.id }],
			repeats: 1,
		});
		await waitForEnd(agent.id, id);

		expect((await Container.get(ModelComparisonRepository).find(agent.id, id))?.status).toBe(
			'completed',
		);
		// Each runtime that a replay built has the guard on.
		const guardOfEachRuntime = reconstruct.mock.calls.map(
			([, , , , , , , , options]) => options?.safeTestingEnabled,
		);
		reconstruct.mockRestore();
		expect(new Set(guardOfEachRuntime)).toEqual(new Set([true]));
	}, 180_000);

	it('cancels a comparison: the runs end cancelled and none completes after the cancel', async () => {
		const { owner, project, agent, credential } = await createAgentWithGoldCase();
		let release: () => void = () => {};
		streamedGate = new Promise<void>((resolve) => {
			release = resolve;
		});

		const runner = Container.get(ModelComparisonRunner);
		const { id } = await runner.start(owner, project.id, agent.id, {
			models: [{ model: 'openai/gpt-4o', credential: credential.id }],
			repeats: 2,
		});
		await vi.waitFor(() => expect(streamedCalls).toBe(1), { timeout: 60_000, interval: 100 });

		expect(await runner.cancel(agent.id, id)).toBe(true);
		release();
		await waitForEnd(agent.id, id);

		expect((await Container.get(ModelComparisonRepository).find(agent.id, id))?.status).toBe(
			'cancelled',
		);
		const runs = await Container.get(ModelComparisonRunRepository).listByComparison(id);
		expect(runs).toHaveLength(4);
		expect(runs.map((run) => run.status)).toEqual([
			'cancelled',
			'cancelled',
			'cancelled',
			'cancelled',
		]);
		// Only the run that was in flight started. The others never reached the model.
		expect(streamedCalls).toBe(1);
	}, 180_000);

	it('does not show or change the data of an agent to a caller from another project', async () => {
		const { owner, project, agent, goldCase } = await createAgentWithGoldCase();
		const stranger = await createTeamProject();
		const comparison = await Container.get(ModelComparisonRepository).create({
			agentId: agent.id,
			createdBy: owner.id,
			baseline: { model: 'openai/gpt-4o-mini', credential: 'cred-1' },
			models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }],
			repeats: 1,
			skipped: [],
		});
		const goldCases = Container.get(GoldCaseService);
		const comparisons = Container.get(ModelComparisonService);

		await expect(goldCases.list(owner, stranger.id, agent.id)).rejects.toThrow(NotFoundError);
		await expect(
			goldCases.setState(owner, stranger.id, agent.id, goldCase.threadId, 'empty'),
		).rejects.toThrow(NotFoundError);
		await expect(comparisons.list(stranger.id, agent.id)).rejects.toThrow(NotFoundError);
		await expect(comparisons.get(owner, stranger.id, agent.id, comparison.id)).rejects.toThrow(
			NotFoundError,
		);
		await expect(comparisons.cancel(stranger.id, agent.id, comparison.id)).rejects.toThrow(
			NotFoundError,
		);
		await expect(comparisons.remove(stranger.id, agent.id, comparison.id)).rejects.toThrow(
			NotFoundError,
		);

		// Nothing was removed.
		expect(await goldCases.list(owner, project.id, agent.id)).toHaveLength(1);
		expect(
			await Container.get(ModelComparisonRepository).find(agent.id, comparison.id),
		).not.toBeNull();
	}, 180_000);

	describe('scheduled quality checks', () => {
		async function publish(agentId: string) {
			const versionId = randomUUID();
			const agent = await Container.get(AgentRepository).findOneByOrFail({ id: agentId });
			await Container.get(AgentHistoryRepository).saveVersion(
				{ versionId, agentId, schema: agent.schema, tools: {}, publishedBy: 'test' },
				{},
			);
			await Container.get(AgentRepository).update({ id: agentId }, { activeVersionId: versionId });
		}

		const report = {
			dispatched: () => 'dispatched' as never,
			notDispatched: () => 'not-dispatched' as never,
		} as never;

		beforeEach(() => {
			vi.spyOn(Container.get(ModelComparisonFlagGate), 'isEnabled').mockResolvedValue(true);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('runs a check of the tried models; a capped check keeps it, a full check replaces both', async () => {
			const { owner, project, agent, credential, goldCase } = await createAgentWithGoldCase();
			await publish(agent.id);
			// The scripted model has no price. The cap needs an estimate, so the original session gets a
			// cost. The replays still have no price, so the cap counts them at this cost.
			await Container.get(AgentExecutionRepository).update(
				{ threadId: goldCase.threadId },
				{ cost: 0.001 },
			);
			const tried = { model: 'openai/gpt-4o', credential: credential.id };
			const manual = await Container.get(ModelComparisonRunner).start(owner, project.id, agent.id, {
				models: [tried],
				repeats: 1,
			});
			await waitForEnd(agent.id, manual.id);

			const saved = await Container.get(QualityCheckScheduleService).save(
				owner,
				project.id,
				agent.id,
				{ cadence: 'weekly', spendCapUsd: 50 },
			);
			expect(saved.nextRunAt).not.toBeNull();

			const decision = await Container.get(QualityCheckTaskHandler).execute(
				{ id: 1, jobId: 1, payload: { agentId: agent.id } } as never,
				report,
			);
			expect(decision).toBe('dispatched');
			const schedule = await Container.get(QualityCheckScheduleRepository).find(agent.id);
			expect(schedule?.lastOutcome).toBe('started');
			const firstCheck = schedule!.lastComparisonId!;
			await waitForEnd(agent.id, firstCheck);
			const first = await Container.get(ModelComparisonRepository).find(agent.id, firstCheck);
			expect(first).toMatchObject({ trigger: 'schedule', spendCapUsd: 50, status: 'completed' });

			// A cap below the cost of one run stops the check after its first run, before the tried model
			// runs. The first check keeps the result of that model.
			const capped = await Container.get(ModelComparisonRunner).start(
				owner,
				project.id,
				agent.id,
				{ models: [tried], repeats: 1 },
				{ trigger: 'schedule', spendCapUsd: 0.000_001 },
			);
			await waitForEnd(agent.id, capped.id);
			const cappedRow = await Container.get(ModelComparisonRepository).find(agent.id, capped.id);
			expect(cappedRow).toMatchObject({ status: 'completed', error: SPEND_CAP_USED_UP });
			expect(
				await Container.get(ModelComparisonRepository).find(agent.id, firstCheck),
			).not.toBeNull();

			// A check where every model runs replaces both earlier checks.
			const full = await Container.get(ModelComparisonRunner).start(
				owner,
				project.id,
				agent.id,
				{ models: [tried], repeats: 1 },
				{ trigger: 'schedule', spendCapUsd: 50 },
			);
			await waitForEnd(agent.id, full.id);
			await vi.waitFor(
				async () => {
					const repo = Container.get(ModelComparisonRepository);
					expect(await repo.find(agent.id, firstCheck)).toBeNull();
					expect(await repo.find(agent.id, capped.id)).toBeNull();
				},
				{ timeout: 30_000, interval: 250 },
			);
			// The manual comparison stays.
			expect(
				await Container.get(ModelComparisonRepository).find(agent.id, manual.id),
			).not.toBeNull();
		}, 180_000);
	});
});
