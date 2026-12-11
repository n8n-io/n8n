import { MANAGED_CREDENTIAL_TOKEN, type AgentTestScenario } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { onScopeDispose, ref, toValue, type MaybeRefOrGetter } from 'vue';

import { generateAgentTestScenarios } from '@/features/agents/composables/useAgentApi';
import type { AgentJsonConfig } from '@/features/agents/types';

/** `unavailable`: the agent cannot generate scenarios. `failed`: the request failed or returned none. */
export type AgentTestScenariosState = 'loading' | 'ready' | 'unavailable' | 'failed';

/** True when the agent has the instructions, model and credential that scenario generation needs. */
export function canGenerateTestScenarios(config: AgentJsonConfig | null | undefined): boolean {
	if (!config) return false;
	return Boolean(
		config.instructions?.trim() &&
			config.model?.trim() &&
			config.credential?.trim() &&
			config.credential !== MANAGED_CREDENTIAL_TOKEN,
	);
}

const MAX_CACHED_VERSIONS = 20;

// One generation for each agent version, shared by every empty state in this tab.
const scenarioCache = new Map<string, Promise<AgentTestScenario[]>>();

/** Clears the cached scenarios. Tests use it to isolate cases. */
export function clearAgentTestScenariosCache() {
	scenarioCache.clear();
}

/** Drops a request from the cache, unless a newer request took its place. */
function forget(key: string, request: Promise<AgentTestScenario[]>) {
	if (scenarioCache.get(key) === request) scenarioCache.delete(key);
}

async function cachedScenarios(
	generate: () => Promise<AgentTestScenario[]>,
	key: string,
): Promise<AgentTestScenario[]> {
	const cached = scenarioCache.get(key);
	if (cached) return await cached;

	const request = generate();
	scenarioCache.set(key, request);
	for (const oldest of scenarioCache.keys()) {
		if (scenarioCache.size <= MAX_CACHED_VERSIONS) break;
		scenarioCache.delete(oldest);
	}
	// A failed or empty generation is not cached, so the next open tries again.
	void request.then(
		(result) => {
			if (result.length === 0) forget(key, request);
		},
		() => forget(key, request),
	);
	return await request;
}

/**
 * Loads generated test scenarios for the current agent version. Results are
 * cached for each version, so reopening the test chat does not call the
 * model again until the agent changes.
 */
export function useAgentTestScenarios(options: {
	projectId: MaybeRefOrGetter<string>;
	agentId: MaybeRefOrGetter<string>;
	/** Identifies the saved agent version. Read after `beforeGenerate`, which can save a new version. */
	versionKey: MaybeRefOrGetter<string | null | undefined>;
	canGenerate: MaybeRefOrGetter<boolean>;
	beforeGenerate?: () => Promise<void> | void;
}) {
	const rootStore = useRootStore();
	const state = ref<AgentTestScenariosState>('loading');
	const scenarios = ref<AgentTestScenario[]>([]);
	// Only the latest load writes its result, and none writes after the scope ends.
	let currentLoad: object | undefined;

	onScopeDispose(() => {
		currentLoad = undefined;
	});

	async function load() {
		const thisLoad = {};
		currentLoad = thisLoad;
		const isCurrent = () => currentLoad === thisLoad;

		if (!toValue(options.canGenerate)) {
			scenarios.value = [];
			state.value = 'unavailable';
			return;
		}

		state.value = 'loading';
		let result: AgentTestScenario[];
		try {
			await options.beforeGenerate?.();
			if (!isCurrent()) return;

			const projectId = toValue(options.projectId);
			const agentId = toValue(options.agentId);
			result = await cachedScenarios(
				async () =>
					(
						await generateAgentTestScenarios(rootStore.restApiContext, projectId, agentId)
					).scenarios.filter((scenario) => scenario.prompt.trim()),
				JSON.stringify([projectId, agentId, toValue(options.versionKey)]),
			);
		} catch {
			result = [];
		}

		if (!isCurrent()) return;
		scenarios.value = result;
		state.value = result.length > 0 ? 'ready' : 'failed';
	}

	return { state, scenarios, load };
}
