import {
	MANAGED_CREDENTIAL_TOKEN,
	type AgentTestScenario,
	type GenerateAgentTestScenariosResponse,
} from '@n8n/api-types';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';

import {
	canGenerateTestScenarios,
	clearAgentTestScenariosCache,
	useAgentTestScenarios,
} from '@/features/agents/composables/useAgentTestScenarios';
import type { AgentJsonConfig } from '@/features/agents/types';

const { generateAgentTestScenariosMock } = vi.hoisted(() => ({
	generateAgentTestScenariosMock: vi.fn(),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	generateAgentTestScenarios: (...args: unknown[]) => generateAgentTestScenariosMock(...args),
}));

function response(...prompts: string[]): GenerateAgentTestScenariosResponse {
	return { scenarios: prompts.map((prompt): AgentTestScenario => ({ prompt })) };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup(
	options: Partial<Parameters<typeof useAgentTestScenarios>[0]> & { versionKey?: string } = {},
) {
	const scope = effectScope();
	const versionKey = ref<string | null | undefined>(options.versionKey ?? 'v1');
	const canGenerate = ref(true);
	const result = scope.run(() =>
		useAgentTestScenarios({
			projectId: 'project-1',
			agentId: 'agent-1',
			canGenerate,
			...options,
			versionKey,
		}),
	)!;
	return { ...result, scope, versionKey, canGenerate };
}

const readyConfig: AgentJsonConfig = {
	name: 'Support Agent',
	instructions: 'Answer billing questions.',
	model: 'openai/gpt-4o',
	credential: 'cred-1',
};

describe('canGenerateTestScenarios', () => {
	it.each([
		['a ready agent', readyConfig, true],
		['no config', null, false],
		['no instructions', { ...readyConfig, instructions: undefined }, false],
		['blank instructions', { ...readyConfig, instructions: '  ' }, false],
		['no model', { ...readyConfig, model: undefined }, false],
		['a blank model', { ...readyConfig, model: '  ' }, false],
		['no credential', { ...readyConfig, credential: undefined }, false],
		['a blank credential', { ...readyConfig, credential: '  ' }, false],
		[
			'the legacy managed credential',
			{ ...readyConfig, credential: MANAGED_CREDENTIAL_TOKEN },
			false,
		],
	])('decides whether %s can generate scenarios', (_, config, expected) => {
		expect(canGenerateTestScenarios(config as AgentJsonConfig | null)).toBe(expected);
	});
});

describe('useAgentTestScenarios', () => {
	beforeEach(() => {
		generateAgentTestScenariosMock.mockReset();
		clearAgentTestScenariosCache();
	});

	it('is loading with no scenarios before the first load settles, then ready', async () => {
		generateAgentTestScenariosMock.mockResolvedValueOnce(response('One', '  ', 'Two'));
		const { state, scenarios, load } = setup();

		expect(state.value).toBe('loading');
		expect(scenarios.value).toEqual([]);

		await load();

		expect(state.value).toBe('ready');
		expect(scenarios.value).toEqual([{ prompt: 'One' }, { prompt: 'Two' }]);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledExactlyOnceWith(
			{ baseUrl: 'http://localhost:5678' },
			'project-1',
			'agent-1',
		);
	});

	it('runs without a beforeGenerate hook', async () => {
		generateAgentTestScenariosMock.mockResolvedValueOnce(response('One'));
		const { state, load } = setup({ beforeGenerate: undefined });

		await load();

		expect(state.value).toBe('ready');
	});

	it('clears the scenarios when the agent can no longer generate them', async () => {
		generateAgentTestScenariosMock.mockResolvedValueOnce(response('One'));
		const { state, scenarios, load, canGenerate } = setup();
		await load();

		canGenerate.value = false;
		await load();

		expect(state.value).toBe('unavailable');
		expect(scenarios.value).toEqual([]);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1);
	});

	it.each([
		['fails', () => Promise.reject(new Error('Model unavailable'))],
		['returns no scenarios', () => Promise.resolve(response('   '))],
	])('clears earlier scenarios when a new version %s', async (_, nextResult) => {
		generateAgentTestScenariosMock
			.mockResolvedValueOnce(response('One'))
			.mockImplementationOnce(nextResult);
		const { state, scenarios, load, versionKey } = setup();
		await load();

		versionKey.value = 'v2';
		await load();

		expect(state.value).toBe('failed');
		expect(scenarios.value).toEqual([]);
	});

	it('reads the version after beforeGenerate, which can save a new version', async () => {
		generateAgentTestScenariosMock
			.mockResolvedValueOnce(response('Saved version'))
			.mockResolvedValueOnce(response('Unused'));
		const first = setup({
			versionKey: 'draft',
			beforeGenerate: () => {
				first.versionKey.value = 'saved';
			},
		});
		await first.load();

		const reopened = setup({ versionKey: 'saved' });
		await reopened.load();

		expect(reopened.scenarios.value).toEqual([{ prompt: 'Saved version' }]);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1);
	});

	it('keeps a null and a missing version apart from a real version', async () => {
		generateAgentTestScenariosMock
			.mockResolvedValueOnce(response('No version'))
			.mockResolvedValueOnce(response('Real version'));
		const first = setup();
		first.versionKey.value = null;
		await first.load();

		const second = setup({ versionKey: 'null' });
		await second.load();

		expect(second.scenarios.value).toEqual([{ prompt: 'Real version' }]);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
	});

	it('writes only the result of the latest load', async () => {
		const slow = deferred<GenerateAgentTestScenariosResponse>();
		generateAgentTestScenariosMock
			.mockReturnValueOnce(slow.promise)
			.mockResolvedValueOnce(response('Latest'));
		const { state, scenarios, load, versionKey } = setup();

		const firstLoad = load();
		await flushPromises();
		versionKey.value = 'v2';
		await load();
		slow.resolve(response('Stale'));
		await firstLoad;

		expect(state.value).toBe('ready');
		expect(scenarios.value).toEqual([{ prompt: 'Latest' }]);
	});

	it('does not generate when a newer load starts while beforeGenerate runs', async () => {
		const saving = deferred<void>();
		generateAgentTestScenariosMock.mockResolvedValue(response('One'));
		const beforeGenerate = vi.fn().mockReturnValueOnce(saving.promise);
		const { state, load, canGenerate } = setup({ beforeGenerate });

		const firstLoad = load();
		// The user removes the credential while the agent saves.
		canGenerate.value = false;
		await load();
		saving.resolve();
		await firstLoad;

		expect(generateAgentTestScenariosMock).not.toHaveBeenCalled();
		expect(state.value).toBe('unavailable');
	});

	it('writes nothing after its scope ends', async () => {
		const slow = deferred<GenerateAgentTestScenariosResponse>();
		generateAgentTestScenariosMock.mockReturnValueOnce(slow.promise);
		const { state, scenarios, load, scope } = setup();

		const pending = load();
		await flushPromises();
		scope.stop();
		slow.resolve(response('Late'));
		await pending;

		expect(state.value).toBe('loading');
		expect(scenarios.value).toEqual([]);
	});

	it('keeps a newer cached request when an older request for the same version fails later', async () => {
		const older = deferred<GenerateAgentTestScenariosResponse>();
		generateAgentTestScenariosMock
			.mockReturnValueOnce(older.promise)
			.mockResolvedValueOnce(response('Newer'));

		const first = setup();
		const firstLoad = first.load();
		await flushPromises();
		clearAgentTestScenariosCache();
		const second = setup();
		await second.load();
		older.reject(new Error('Model unavailable'));
		await firstLoad;
		await flushPromises();

		const third = setup();
		await third.load();

		expect(third.scenarios.value).toEqual([{ prompt: 'Newer' }]);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
	});

	it('keeps the 20 latest versions in the cache', async () => {
		generateAgentTestScenariosMock.mockImplementation(async () => response('Scenario'));
		for (let version = 0; version <= 20; version++) {
			await setup({ versionKey: `v${version}` }).load();
		}
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(21);

		// v1 is the oldest version left. v0 was dropped.
		await setup({ versionKey: 'v1' }).load();
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(21);
		await setup({ versionKey: 'v0' }).load();
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(22);
	});
});
