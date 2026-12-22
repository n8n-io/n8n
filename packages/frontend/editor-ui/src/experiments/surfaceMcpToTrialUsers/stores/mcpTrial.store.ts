import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { MCP_SETTINGS_VIEW, useMCPStore } from '@n8n/frontend-module-mcp';
import { makeRestApiRequest } from '@n8n/rest-api-client/utils';
import { STORES } from '@n8n/stores';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { z } from 'zod/v4';

import {
	BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT,
	EXPERIMENTS_TO_TRACK,
	MCP_TRIAL_EXPERIMENT as EXPERIMENT,
} from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getCloudAssignedVariant } from '@/experiments/buildManuallyByDefault/enrollment';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

const visitSchema = z.union([
	z.object({ status: z.enum(['inactive', 'unknown', 'excluded']) }),
	z.object({
		status: z.literal('assigned'),
		eligibleAt: z.number(),
		hasUsedMcp: z.boolean(),
		hasConnectedClient: z.boolean(),
		canUsePrompt: z.boolean(),
	}),
]);

type Surface = 'canvas' | 'sidebar';
type PromptSource = 'connected' | 'reopen';

export const useMcpTrialStore = defineStore(STORES.EXPERIMENT_MCP_TRIAL, () => {
	const cloud = useCloudPlanStore();
	const settings = useSettingsStore();
	const users = useUsersStore();
	const root = useRootStore();
	const router = useRouter();
	const posthog = usePostHog();
	const telemetry = useTelemetry();
	const dismissedBy = useStorage('N8N_MCP_TRIAL_DISMISSED_BY');
	const copiedBy = useStorage('N8N_MCP_TRIAL_COPIED_BY');
	const state = ref<z.infer<typeof visitSchema>>({ status: 'inactive' });
	const promptSource = ref<PromptSource>();
	const viewed = new Set<Surface>();
	const exposed = new Set<string>();
	const userId = computed(() => users.currentUser?.id);
	const arm = computed(() => {
		if (
			!userId.value ||
			!settings.isCloudDeployment ||
			!users.isInstanceOwner ||
			!cloud.hasCloudPlan
		)
			return;
		const value = posthog.getVariant(EXPERIMENT.name);
		return value === EXPERIMENT.control || value === EXPERIMENT.variant ? value : undefined;
	});
	// A null sidebar preference renders expanded until the plan check resolves.
	const startExpanded = computed(() => !!arm.value && state.value.status !== 'excluded');
	const assignment = computed(() => (state.value.status === 'assigned' ? state.value : undefined));
	const isEnabled = computed(() => !!arm.value && !!assignment.value);
	const isTreatment = computed(() => isEnabled.value && arm.value === EXPERIMENT.variant);
	const accessEnabled = computed(() => !!settings.moduleSettings.mcp?.mcpAccessEnabled);
	const hasConnectedClient = computed(
		() => accessEnabled.value && !!assignment.value?.hasConnectedClient,
	);
	// A new consent has its own scope check, independent of any existing read-only client.
	const shouldShowConsentPrompt = computed(
		() => isTreatment.value && !assignment.value?.hasUsedMcp,
	);
	const shouldShowEntryPoints = computed(
		() =>
			shouldShowConsentPrompt.value &&
			(!hasConnectedClient.value || !!assignment.value?.canUsePrompt),
	);
	const shouldShowSidebar = computed(
		() => shouldShowEntryPoints.value && dismissedBy.value !== userId.value,
	);
	const hasCopiedPrompt = computed(() => copiedBy.value === userId.value);
	const promptReady = computed(() => shouldShowEntryPoints.value && hasConnectedClient.value);
	watch(
		promptReady,
		(ready) => {
			if (!ready) promptSource.value = undefined;
		},
		{ flush: 'sync' },
	);

	let generation = 0;
	let loading = false;
	watch(
		[userId, arm],
		([id], [previousId]) => {
			generation++;
			loading = false;
			state.value = { status: 'inactive' };
			if (id !== previousId) {
				viewed.clear();
				exposed.clear();
			}
		},
		{ flush: 'sync' },
	);

	watch(
		isEnabled,
		(enabled) => {
			posthog.setExperimentEligible(EXPERIMENT.name, enabled);
			const variant = arm.value;
			if (!enabled || !variant || exposed.has(variant)) return;
			exposed.add(variant);
			posthog.trackExposure(EXPERIMENT.name);
			const concurrent: Record<string, string> = {};
			for (const name of EXPERIMENTS_TO_TRACK) {
				if (name === EXPERIMENT.name) continue;
				const value = posthog.getVariant(name);
				if (typeof value === 'string') concurrent[name] = value;
			}
			const canvas = getCloudAssignedVariant(cloud.currentUserCloudInfo);
			if (canvas) concurrent[BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.name] = canvas;
			telemetry.track(
				TELEMETRY_EVENT.MCP.DISCOVERY_EXPOSED,
				getExperimentTelemetryPayload(EXPERIMENT, variant, {
					eligible_at: assignment.value?.eligibleAt,
					concurrent_experiments: concurrent,
				}),
			);
		},
		{ flush: 'sync' },
	);

	async function refresh() {
		if (!arm.value || loading) return;
		const current = generation;
		loading = true;
		try {
			let isTrial: boolean | undefined;
			if (!assignment.value) {
				// A missing plan still lets the server restore an earlier enrollment.
				const plan = await cloud.getOwnerCurrentPlan().catch(() => undefined);
				if (current !== generation) return;
				const group = plan?.metadata?.group;
				isTrial = group ? group === 'trial' : undefined;
			}
			const response = await makeRestApiRequest<unknown>(
				root.restApiContext,
				'POST',
				'/me/mcp-discovery/visit-v2',
				{ isTrial },
			);
			if (current === generation) state.value = visitSchema.parse(response);
		} catch {
			if (current === generation && !assignment.value) state.value = { status: 'unknown' };
		} finally {
			if (current === generation) loading = false;
		}
	}

	function trackEntry(surface: Surface, action: 'viewed' | 'clicked') {
		if (!shouldShowEntryPoints.value) return;
		telemetry.track(
			action === 'viewed'
				? TELEMETRY_EVENT.MCP.DISCOVERY_ENTRY_VIEWED
				: TELEMETRY_EVENT.MCP.DISCOVERY_ENTRY_CLICKED,
			getExperimentTelemetryPayload(EXPERIMENT, EXPERIMENT.variant, {
				surface,
				cta_stage: hasConnectedClient.value ? 'prompt' : accessEnabled.value ? 'connect' : 'build',
			}),
		);
	}

	function trackView(surface: Surface) {
		if (!shouldShowEntryPoints.value || viewed.has(surface)) return;
		viewed.add(surface);
		trackEntry(surface, 'viewed');
	}

	function trackPrompt(source: PromptSource | 'consent', action: 'viewed' | 'copied') {
		if (!shouldShowConsentPrompt.value) return;
		if (action === 'copied') copiedBy.value = userId.value ?? null;
		telemetry.track(
			action === 'viewed'
				? TELEMETRY_EVENT.MCP.FIRST_PROMPT_VIEWED
				: TELEMETRY_EVENT.MCP.FIRST_PROMPT_COPIED,
			getExperimentTelemetryPayload(EXPERIMENT, EXPERIMENT.variant, { source }),
		);
	}

	function dismissSidebar() {
		if (shouldShowSidebar.value) dismissedBy.value = userId.value ?? null;
	}

	async function openEntry(surface: Surface) {
		if (!shouldShowEntryPoints.value) return;
		trackEntry(surface, 'clicked');
		if (promptReady.value) {
			promptSource.value = 'reopen';
			return;
		}
		const current = generation;
		const failure = await router.push({ name: MCP_SETTINGS_VIEW });
		if (!failure && current === generation && accessEnabled.value && shouldShowEntryPoints.value) {
			useMCPStore().openConnectPopover();
		}
	}

	return {
		userId,
		arm,
		state,
		isEnabled,
		startExpanded,
		isTreatment,
		hasConnectedClient,
		shouldShowEntryPoints,
		shouldShowSidebar,
		shouldShowConsentPrompt,
		hasCopiedPrompt,
		promptReady,
		promptSource,
		refresh,
		trackView,
		trackPrompt,
		dismissSidebar,
		openEntry,
	};
});
