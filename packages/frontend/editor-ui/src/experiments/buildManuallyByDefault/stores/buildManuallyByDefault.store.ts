import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useMCPStore } from '@n8n/frontend-module-mcp';
import { STORES } from '@n8n/stores';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ITelemetryTrackProperties } from 'n8n-workflow';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';

import { BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT as EXPERIMENT } from '@/app/constants/experiments';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

import { type BuildManuallyByDefaultVariant, getCloudAssignedVariant } from '../enrollment';

export type { BuildManuallyByDefaultVariant };

export type EmptyCanvasConnectOption = 'claude' | 'other_assistants';

export type FirstLandingEntryPoint = 'root' | 'onboarding_link';
export type FirstLandingDestination = 'canvas' | 'assistant';

// Cloud assigns an arm only at signup, so an older account cannot have a first landing.
const NEW_OWNER_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export const LANDED_ON_CANVAS_STORAGE_KEY = 'N8N_BUILD_MANUALLY_BY_DEFAULT_LANDED';

/** Reads the ids of the users who already landed. A malformed value counts as none. */
function parseLandedUserIds(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

export const useBuildManuallyByDefaultStore = defineStore(
	STORES.EXPERIMENT_BUILD_MANUALLY_BY_DEFAULT,
	() => {
		const cloudPlanStore = useCloudPlanStore();
		const settingsStore = useSettingsStore();
		const usersStore = useUsersStore();
		const telemetry = useTelemetry();
		// Assignment is per user, so the landing is too. Users who share a browser each get it once.
		const landedStorage = useStorage(LANDED_ON_CANVAS_STORAGE_KEY);
		const landedUserIds = computed(() => parseLandedUserIds(landedStorage.value));

		/**
		 * The only place that reads the assigned arm: the one that n8n Cloud saved at
		 * signup. Callers must not read PostHog for this experiment directly.
		 */
		const currentVariant = computed(() =>
			getCloudAssignedVariant(cloudPlanStore.currentUserCloudInfo),
		);

		/** Loads the Cloud account when the app has not loaded it yet. A failure leaves no arm. */
		async function loadAssignment() {
			if (cloudPlanStore.currentUserCloudInfo || !cloudPlanStore.hasCloudPlan) return;
			try {
				await cloudPlanStore.fetchUserCloudAccount();
			} catch {
				// No arm: the user keeps today's experience.
			}
		}

		// Sent once in each session for each user and every arm, control included, with the
		// saved arm. Keyed by user, because a logout and login keep this store.
		const trackedParticipations = new Set<string>();
		watch(
			[currentVariant, () => usersStore.currentUserId],
			([variant, userId]) => {
				if (!variant || !userId) return;
				const key = `${userId}:${variant}`;
				if (trackedParticipations.has(key)) return;
				trackedParticipations.add(key);
				telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT, {
					name: EXPERIMENT.name,
					variant,
				});
			},
			{ immediate: true },
		);

		const landsOnCanvas = computed(
			() =>
				currentVariant.value === EXPERIMENT.canvas ||
				currentVariant.value === EXPERIMENT.canvasComposer,
		);
		const isComposerVariant = computed(() => currentVariant.value === EXPERIMENT.canvasComposer);

		/** True until the user reaches `/` or the onboarding link one time, in every arm. */
		const isFirstLanding = computed(() => {
			const userId = usersStore.currentUserId;
			return !!userId && !!currentVariant.value && !landedUserIds.value.includes(userId);
		});

		/** Only the first landing of each user changes. Later visits keep today's behavior. */
		const shouldLandOnCanvas = computed(() => isFirstLanding.value && landsOnCanvas.value);

		/**
		 * False for users who cannot have a first landing, so they do not wait for the Cloud
		 * account. Cloud assigns an arm only at signup, so only a new owner can have one.
		 */
		function mayHaveFirstLanding(): boolean {
			const user = usersStore.currentUser;
			if (!user || !cloudPlanStore.hasCloudPlan || landedUserIds.value.includes(user.id)) {
				return false;
			}
			if (currentVariant.value) return true;
			const createdAtMs = user.createdAt ? new Date(user.createdAt).getTime() : Number.NaN;
			return Number.isFinite(createdAtMs) && Date.now() - createdAtMs < NEW_OWNER_MAX_AGE_MS;
		}

		/**
		 * Records the first landing in every arm, so the analysis can compare the users who
		 * reached it. Control records it too, as the users who would have landed on the canvas.
		 * `destination` overrides the arm's landing when the user got another one, for example
		 * when the arm arrived too late.
		 */
		function recordFirstLanding(
			entryPoint: FirstLandingEntryPoint,
			destination?: FirstLandingDestination,
		) {
			const userId = usersStore.currentUserId;
			const variant = currentVariant.value;
			if (!userId || !variant || !isFirstLanding.value) return;
			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.FIRST_EDITOR_LANDING_REACHED,
				getExperimentTelemetryPayload(EXPERIMENT, variant, {
					entry_point: entryPoint,
					destination: destination ?? (landsOnCanvas.value ? 'canvas' : 'assistant'),
				}),
			);
			landedStorage.value = JSON.stringify([...landedUserIds.value, userId]);
		}

		// Unknown until the check answers, so users with a client never see the row flash.
		const mcpClientState = ref<'unknown' | 'connected' | 'none'>('unknown');
		const showConnectRow = computed(() => mcpClientState.value === 'none');

		async function refreshConnectedMcpClients() {
			if (!isComposerVariant.value) return;
			// Hide the row again while this check runs, so an old answer never shows.
			mcpClientState.value = 'unknown';
			if (settingsStore.moduleSettings.mcp?.mcpAccessEnabled !== true) {
				mcpClientState.value = 'none';
				return;
			}
			try {
				const clients = await useMCPStore().fetchOAuthClientsPreview(1);
				mcpClientState.value = clients.length > 0 ? 'connected' : 'none';
			} catch {
				// Show the row when the check fails. It only links to the MCP setup.
				mcpClientState.value = 'none';
			}
		}

		// Set when the composer minimizes, read once by the canvas Assistant button.
		const isAssistantButtonHighlightPending = ref(false);

		// Keeps the payload type, so each registry event checks its own properties.
		function composerPayload<const T extends ITelemetryTrackProperties>(payload: T) {
			return getExperimentTelemetryPayload(EXPERIMENT, EXPERIMENT.canvasComposer, payload);
		}

		function trackComposerShown() {
			if (!isComposerVariant.value) return;
			telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_SHOWN, composerPayload({}));
		}

		function trackComposerPromptSent(prompt: string) {
			if (!isComposerVariant.value) return;
			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_PROMPT_SENT,
				composerPayload({ prompt_length: prompt.length }),
			);
		}

		function minimizeComposer() {
			if (!isComposerVariant.value) return;
			isAssistantButtonHighlightPending.value = true;
			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_MINIMIZED,
				composerPayload({}),
			);
		}

		/** Returns true once after each minimize, so the button highlights one time. */
		function consumeAssistantButtonHighlight(): boolean {
			if (!isAssistantButtonHighlightPending.value) return false;
			isAssistantButtonHighlightPending.value = false;
			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.CANVAS_ASSISTANT_BUTTON_TIP_SHOWN,
				composerPayload({}),
			);
			return true;
		}

		function trackConnectOptionClicked(client: EmptyCanvasConnectOption) {
			if (!isComposerVariant.value) return;
			telemetry.track(
				TELEMETRY_EVENT.MCP.EMPTY_CANVAS_CONNECT_OPTION_CLICKED,
				composerPayload({ client }),
			);
		}

		return {
			currentVariant,
			loadAssignment,
			isComposerVariant,
			shouldLandOnCanvas,
			mayHaveFirstLanding,
			recordFirstLanding,
			showConnectRow,
			refreshConnectedMcpClients,
			isAssistantButtonHighlightPending,
			trackComposerShown,
			trackComposerPromptSent,
			minimizeComposer,
			consumeAssistantButtonHighlight,
			trackConnectOptionClicked,
		};
	},
);
