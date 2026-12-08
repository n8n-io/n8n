import { MANAGED_CREDENTIAL_TOKEN, type AgentTestScenario } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { onScopeDispose, ref, toValue, type MaybeRefOrGetter } from 'vue';

import { generateAgentTestScenarios } from '@/features/agents/composables/useAgentApi';
import type { AgentJsonConfig } from '@/features/agents/types';

/** `unavailable`: the agent cannot generate scenarios. `failed`: the request failed or returned none. */
export type AgentTestScenariosState = 'idle' | 'loading' | 'ready' | 'unavailable' | 'failed';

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

function cacheKey(projectId: string, agentId: string, versionKey: string): string {
	return JSON.stringify([projectId, agentId, versionKey]);
}

function rememberInCache(key: string, request: Promise<AgentTestScenario[]>) {
	scenarioCache.delete(key);
	scenarioCache.set(key, request);
	while (scenarioCache.size > MAX_CACHED_VERSIONS) {
		const oldest = scenarioCache.keys().next().value;
		if (oldest === undefined) break;
		scenarioCache.delete(oldest);
	}
}

/** Clears the cached scenarios. Tests use it to isolate cases. */
export function clearAgentTestScenariosCache() {
	scenarioCache.clear();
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
	const state = ref<AgentTestScenariosState>('idle');
	const scenarios = ref<AgentTestScenario[]>([]);
	let requestVersion = 0;

	onScopeDispose(() => {
		requestVersion += 1;
	});

	async function load() {
		const currentRequest = ++requestVersion;

		if (!toValue(options.canGenerate)) {
			scenarios.value = [];
			state.value = 'unavailable';
			return;
		}

		state.value = 'loading';
		let key: string | undefined;
		let request: Promise<AgentTestScenario[]> | undefined;

		// A failed or empty generation is not cached, so the next open tries again.
		// Another empty state can have cached a newer request under the same key: keep it.
		const forget = () => {
			if (key !== undefined && scenarioCache.get(key) === request) scenarioCache.delete(key);
		};

		try {
			await options.beforeGenerate?.();
			if (currentRequest !== requestVersion) return;

			const projectId = toValue(options.projectId);
			const agentId = toValue(options.agentId);
			key = cacheKey(projectId, agentId, toValue(options.versionKey) ?? '');

			request = scenarioCache.get(key);
			if (!request) {
				request = generateAgentTestScenarios(rootStore.restApiContext, projectId, agentId).then(
					(response) => response.scenarios.filter((scenario) => scenario.prompt.trim()),
				);
				rememberInCache(key, request);
			}

			const result = await request;
			if (result.length === 0) forget();
			if (currentRequest !== requestVersion) return;

			if (result.length === 0) {
				scenarios.value = [];
				state.value = 'failed';
				return;
			}

			scenarios.value = result;
			state.value = 'ready';
		} catch {
			forget();
			if (currentRequest !== requestVersion) return;
			scenarios.value = [];
			state.value = 'failed';
		}
	}

	return { state, scenarios, load };
}
