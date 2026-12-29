import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { AI_GATEWAY_MANAGED_TAG, type AgentJsonMcpServerConfig } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsAdoptionNudgesStore } from '@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store';
import { useDismissedGatewayActions } from '@/features/ai/instanceAi/composables/useDismissedGatewayActions';
import { useGatewayActionChips } from '@/features/ai/instanceAi/composables/useGatewayActionChips';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';
import { useAgentMcpDiscovery } from './useAgentMcpDiscovery';
import {
	applyDiscoveredConnection,
	registryMcpDefaults,
	type AgentRegistryMcpDraft,
} from './useAgentRegistryMcpConfig';

/**
 * The actions that a blank Agent gets offered, in this order. Its use case is
 * not known yet, so these are tasks that most Agents need.
 */
export const BLANK_AGENT_GATEWAY_ACTION_SLUGS = [
	'n8n-connect-search-the-web',
	'n8n-connect-read-web-page',
	'n8n-connect-extract-text-from-document',
	'n8n-connect-collect-data-across-web',
];

export interface UseBlankAgentGatewayActionsOptions {
	projectId: MaybeRefOrGetter<string>;
	agentId: MaybeRefOrGetter<string>;
	/** True while the Agent has no tool and no MCP server. */
	isBlank: MaybeRefOrGetter<boolean>;
	supportsToolApproval?: boolean;
}

/**
 * The Gateway credits card of a blank Agent: popular actions that the user adds
 * with one click. The card shows only in the variant group of the adoption
 * experiment, and only while Gateway credits can pay for the actions.
 */
export function useBlankAgentGatewayActions(options: UseBlankAgentGatewayActionsOptions) {
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const adoptionNudgesStore = useGatewayCreditsAdoptionNudgesStore();
	const { actions, load: loadActions } = useGatewayActionChips();
	const { discoverRegistry } = useAgentMcpDiscovery(options.projectId);

	const dismissed = useDismissedGatewayActions('blank_agent');

	// Hides the card while its actions are added. A dismissal also survives a reload.
	const isHidden = ref(false);

	watch([() => toValue(options.projectId), () => toValue(options.agentId)], () => {
		isHidden.value = false;
	});
	const isCandidate = computed(
		() =>
			adoptionNudgesStore.isInExperiment &&
			toValue(options.isBlank) &&
			settingsStore.isAiGatewayEnabled,
	);

	watch(
		isCandidate,
		(candidate) => {
			if (!candidate) return;
			if (adoptionNudgesStore.shouldShowNudges) void loadActions();
			void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	const applicableChips = computed<GatewayActionChip[]>(() => {
		if (!isCandidate.value) return [];
		const balance = aiGatewayStore.balance;
		if (balance === undefined || balance <= 0) return [];
		return BLANK_AGENT_GATEWAY_ACTION_SLUGS.flatMap((slug) => {
			const action = actions.value.find((candidate) => candidate.slug === slug);
			return action ? [action] : [];
		});
	});

	// Counts the control group too, which gets no card.
	watch(
		() => isCandidate.value && (aiGatewayStore.balance ?? 0) > 0,
		(applies) => {
			if (applies) adoptionNudgesStore.trackExposure('blank_agent');
		},
		{ immediate: true },
	);

	const slugs = computed(() => applicableChips.value.map(({ slug }) => slug));
	const chips = computed(() =>
		adoptionNudgesStore.shouldShowNudges &&
		!isHidden.value &&
		!dismissed.isDismissed(toValue(options.agentId), slugs.value)
			? applicableChips.value
			: [],
	);

	async function toMcpServer(action: GatewayActionChip): Promise<AgentJsonMcpServerConfig | null> {
		// The same entry that the tools modal saves for a Gateway credits action.
		const draft: AgentRegistryMcpDraft = {
			name: action.title,
			description: action.description,
			authentication: 'none',
			credential: AI_GATEWAY_MANAGED_TAG,
			...registryMcpDefaults(action.nodeTypeName, options.supportsToolApproval),
		};
		const result = await discoverRegistry({ slug: action.slug, aiGateway: true }).catch(() => null);
		return result?.status === 'connected'
			? applyDiscoveredConnection(draft, result.connection)
			: null;
	}

	/**
	 * The MCP server entries of the offered actions, and the titles of the actions
	 * that did not connect. Shows the card again when none connects.
	 */
	async function addAll(): Promise<{ servers: AgentJsonMcpServerConfig[]; failed: string[] }> {
		const offered = chips.value;
		// Hidden before the requests settle, so a second click cannot add the actions twice.
		isHidden.value = true;
		const results = await Promise.all(offered.map(toMcpServer));
		const servers = results.filter((server) => server !== null);
		const failed = offered.filter((_, index) => results[index] === null).map(({ title }) => title);
		// A locked editor discards the result. Let the user retry after it unlocks.
		if (servers.length === 0 || !toValue(options.isBlank)) isHidden.value = false;
		return { servers, failed };
	}

	function dismiss(): void {
		dismissed.dismiss(toValue(options.agentId), slugs.value);
	}

	return { chips, addAll, dismiss };
}
