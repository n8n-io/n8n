import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { getWorkflowsAndFolders } from '@/app/api/workflows';
import { FORCE_FIRST_WORKFLOW_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

import {
	FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT,
	FORCE_FIRST_WORKFLOW_NEW_USER_DAYS,
	type ForceFirstWorkflowStep,
} from '@/experiments/forceFirstWorkflow/constants';
import { readDraftId } from '@/experiments/forceFirstWorkflow/workflows/draftWorkflow';

type ExperimentVariant =
	| typeof FORCE_FIRST_WORKFLOW_EXPERIMENT.control
	| typeof FORCE_FIRST_WORKFLOW_EXPERIMENT.variant;

const DAY_IN_MS = 24 * 60 * 60 * 1000;

export const useForceFirstWorkflowStore = defineStore(
	STORES.EXPERIMENT_FORCE_FIRST_WORKFLOW,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();
		const rootStore = useRootStore();
		const usersStore = useUsersStore();
		const settingsStore = useSettingsStore();

		const hasTrackedExposure = ref(false);
		// True while the view of the flow is open. A modal of another experiment waits for it to close.
		const isFlowOpen = ref(false);
		// The user skipped or published in this session. A new user can have no settings yet, and the
		// users store has no place to keep the callout then.
		const isFinishedInSession = ref(false);

		const currentVariant = computed(() =>
			posthogStore.getVariant(FORCE_FIRST_WORKFLOW_EXPERIMENT.name),
		);
		const experimentVariant = computed<ExperimentVariant | null>(() => {
			const variant = currentVariant.value;

			return variant === FORCE_FIRST_WORKFLOW_EXPERIMENT.control ||
				variant === FORCE_FIRST_WORKFLOW_EXPERIMENT.variant
				? variant
				: null;
		});
		const isVariantEnabled = computed(
			() => experimentVariant.value === FORCE_FIRST_WORKFLOW_EXPERIMENT.variant,
		);

		// No flag says "invited user" or "new signup", so approximate with the owner role,
		// a young account, and no activation yet. Cloud only: self-hosted has no signup redirect.
		const isNewAccount = computed(() => {
			const createdAt = usersStore.currentUser?.createdAt;
			if (!createdAt) return false;

			const ageInMs = Date.now() - new Date(createdAt).getTime();
			return ageInMs <= FORCE_FIRST_WORKFLOW_NEW_USER_DAYS * DAY_IN_MS;
		});
		const isFinished = computed(
			() =>
				isFinishedInSession.value ||
				usersStore.isCalloutDismissed(FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT),
		);
		const isEligibleAccount = computed(
			() =>
				settingsStore.isCloudDeployment &&
				usersStore.isInstanceOwner &&
				isNewAccount.value &&
				usersStore.currentUser?.settings?.userActivated !== true &&
				!isFinished.value,
		);

		// Only a user who has built nothing yet gets the flow. The flow makes its own draft, and that
		// one does not count. Until `loadEligibility` has read the list, nobody is eligible.
		const hasBuiltBefore = ref<boolean>();
		const isEligible = computed(() => isEligibleAccount.value && hasBuiltBefore.value === false);

		// The decision about the flow is open while the list is read, and until the first navigation has
		// ended. Other experiments that would open a modal over the flow wait for it.
		const isReadingEligibility = ref(false);
		const isEligibilitySettled = ref(false);
		const isEligibilityPending = computed(
			() =>
				isReadingEligibility.value ||
				(isVariantEnabled.value && isEligibleAccount.value && !isEligibilitySettled.value),
		);
		let eligibilityRead: Promise<void> | undefined;
		// A read that was dropped must not set its result later.
		let readGeneration = 0;

		/** The first navigation has ended. The flow either decided, or this route does not involve it. */
		function settleEligibility() {
			isEligibilitySettled.value = true;
		}

		/** A path that does not lead to the flow drops the result, so it does not block other modals. */
		function discardEligibility() {
			readGeneration++;
			eligibilityRead = undefined;
			isReadingEligibility.value = false;
			hasBuiltBefore.value = undefined;
		}

		/** Reads the workflows of the user for a visit to `/`. Await it before the guards. */
		async function loadEligibility() {
			if (experimentVariant.value === null || !isEligibleAccount.value) return;

			// Two guards at the same time share one request.
			eligibilityRead ??= readEligibility().finally(() => {
				eligibilityRead = undefined;
			});
			await eligibilityRead;
		}

		async function readEligibility() {
			const generation = ++readGeneration;
			isReadingEligibility.value = true;
			try {
				const { data } = await getWorkflowsAndFolders(rootStore.restApiContext, undefined, {
					take: 2,
				});
				const draftId = usersStore.currentUserId
					? readDraftId(usersStore.currentUserId)
					: undefined;
				if (generation === readGeneration) {
					hasBuiltBefore.value = data.some((workflow) => workflow.id !== draftId);
				}
			} catch {
				// Without the list the user gets the usual landing.
				if (generation === readGeneration) hasBuiltBefore.value = undefined;
			} finally {
				if (generation === readGeneration) isReadingEligibility.value = false;
			}
		}

		const shouldForceFlow = computed(() => isVariantEnabled.value && isEligible.value);
		// Exposure follows the decision point, so control users who are eligible count too.
		const shouldTrackExposure = computed(
			() => experimentVariant.value !== null && isEligible.value && !hasTrackedExposure.value,
		);

		function trackExposure() {
			const variant = experimentVariant.value;
			if (!variant || !shouldTrackExposure.value) return;

			hasTrackedExposure.value = true;
			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_EXPOSED,
				getExperimentTelemetryPayload(FORCE_FIRST_WORKFLOW_EXPERIMENT, variant),
			);
		}

		function trackStepCompleted(step: ForceFirstWorkflowStep, succeeded?: boolean) {
			const variant = experimentVariant.value;
			if (!variant) return;

			telemetry.track(
				TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_STEP_COMPLETED,
				getExperimentTelemetryPayload(FORCE_FIRST_WORKFLOW_EXPERIMENT, variant, {
					step,
					...(succeeded === undefined ? {} : { succeeded }),
				}),
			);
		}

		/** Never prompt this user again. A failed save only means the flow can show once more. */
		async function markFinished() {
			isFinishedInSession.value = true;
			usersStore.setCalloutDismissed(FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT);

			// The users store keeps the settings that the server returns. A new user has no settings
			// until then, and a later callout save would otherwise send the list without this callout.
			try {
				await usersStore.updateUserSettings({
					dismissedCallouts: {
						...usersStore.currentUser?.settings?.dismissedCallouts,
						[FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT]: true,
					},
				});
			} catch {}
		}

		async function skip(step: ForceFirstWorkflowStep) {
			const variant = experimentVariant.value;
			if (variant) {
				telemetry.track(
					TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_SKIPPED,
					getExperimentTelemetryPayload(FORCE_FIRST_WORKFLOW_EXPERIMENT, variant, { step }),
				);
			}
			await markFinished();
		}

		async function complete(workflowId: string) {
			const variant = experimentVariant.value;
			if (variant) {
				telemetry.track(
					TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_PUBLISHED,
					getExperimentTelemetryPayload(FORCE_FIRST_WORKFLOW_EXPERIMENT, variant, {
						workflow_id: workflowId,
					}),
				);
			}
			await markFinished();
		}

		return {
			currentVariant,
			isVariantEnabled,
			isEligible,
			isEligibilityPending,
			settleEligibility,
			discardEligibility,
			isFlowOpen,
			loadEligibility,
			isFinished,
			shouldForceFlow,
			shouldTrackExposure,
			trackExposure,
			trackStepCompleted,
			skip,
			complete,
		};
	},
);
