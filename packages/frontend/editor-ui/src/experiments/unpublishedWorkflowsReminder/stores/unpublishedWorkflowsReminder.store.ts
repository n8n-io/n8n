// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import {
	UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES,
	wasUnpublishedWorkflowsReminderShownRecently,
	type UnpublishedWorkflowsReminderCandidate,
} from '@n8n/api-types';
import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { isRecord } from '@n8n/utils/is-record';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

import {
	UNPUBLISHED_WORKFLOWS_REMINDER_ACTIVITY_WRITE_INTERVAL_MS,
	UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_CHECK_STORAGE_KEY,
	UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_RECHECK_HOURS,
	UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE_STORAGE_KEY,
	UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY,
	UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT,
	UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_STORAGE_KEY,
	type UnpublishedWorkflowsReminderSurface,
} from '@/experiments/unpublishedWorkflowsReminder/constants';
import {
	fetchUnpublishedWorkflowsReminderCandidates,
	fetchUnpublishedWorkflowsReminderStatuses,
	markUnpublishedWorkflowsReminderShown,
} from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.api';
import {
	detectUnpublishedWorkflowsReminderReturn,
	hasRecentSave,
	selectUnpublishedWorkflowsReminderWorkflows,
	type UnpublishedWorkflowsReminderReturn,
} from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.utils';

type UnpublishedWorkflowsReminderVariant =
	| typeof UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.control
	| typeof UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.variant;

/** A workflow that the modal showed, with its 1-based row position. */
export type UnpublishedWorkflowsReminderShownWorkflow = UnpublishedWorkflowsReminderCandidate & {
	position: number;
};

/** The settings record of the last modal: its day and the workflows that it showed. */
type ShownRecord = {
	lastShownDay: string;
	workflows: UnpublishedWorkflowsReminderCandidate[];
};

/**
 * Sent instead of the real day in test mode. It never matches a stored day, so the server does
 * not skip the check because the modal opened recently.
 */
const TEST_MODE_DAY = '9999-12-31';

/** The local calendar day as `YYYY-MM-DD`. */
function localDay(now: number): string {
	const date = new Date(now);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The workflows that the last modal showed, from the user settings, with their row position. */
function toShownWorkflows(record: unknown): UnpublishedWorkflowsReminderShownWorkflow[] {
	if (!isRecord(record) || !Array.isArray(record.workflows)) return [];
	return record.workflows
		.filter(
			(entry): entry is UnpublishedWorkflowsReminderCandidate =>
				isRecord(entry) &&
				typeof entry.id === 'string' &&
				UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW_STATUSES.some((status) => status === entry.status),
		)
		.map((workflow, index) => ({ ...workflow, position: index + 1 }));
}

export const useUnpublishedWorkflowsReminderStore = defineStore(
	STORES.EXPERIMENT_UNPUBLISHED_WORKFLOWS_REMINDER,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();
		const rootStore = useRootStore();
		const usersStore = useUsersStore();
		const uiStore = useUIStore();
		const projectsStore = useProjectsStore();
		const cloudPlanStore = useCloudPlanStore();
		const seenStorage = useStorage(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_STORAGE_KEY);
		/** `<userId>:<timestamp>` of the last check that found no workflow. */
		const emptyCheckStorage = useStorage(UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_CHECK_STORAGE_KEY);
		/** `<userId>:<timestamp>` of the last activity, shared by all tabs of this browser. */
		const lastActiveStorage = useStorage(UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE_STORAGE_KEY);

		/** A check runs now. A page change during the fetch does not start another. */
		let checkRunning = false;
		/**
		 * The check of this app load has a result. Until then, each page change tries again.
		 * It only saves requests, mainly in the control arm, which stores no shown day.
		 */
		let checkDone = false;
		/** The later session that waits for an evaluation. */
		const sessionReturn = ref<UnpublishedWorkflowsReminderReturn | null>(null);

		const experimentVariant = computed<UnpublishedWorkflowsReminderVariant | null>(() => {
			const variant = posthogStore.getVariant(UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name);
			return variant === UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.control ||
				variant === UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.variant
				? variant
				: null;
		});
		const treatmentVariant = computed<
			typeof UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.variant | null
		>(() =>
			experimentVariant.value === UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.variant
				? experimentVariant.value
				: null,
		);

		/**
		 * For manual testing only. A local override with the payload `{ "testMode": true }` skips
		 * the session, interval, exposure and empty-check rules. A payload from PostHog does not count.
		 */
		const localPayload = computed(
			() => posthogStore.overrides[UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name]?.payload,
		);
		const isTestMode = computed(
			() => isRecord(localPayload.value) && localPayload.value.testMode === true,
		);

		/**
		 * For manual testing only. A local override with the payload `{ "idleMinutes": 3 }`
		 * shortens the idle time of a later session. A payload from PostHog does not count.
		 */
		const idleMs = computed(() => {
			const minutes = isRecord(localPayload.value) ? localPayload.value.idleMinutes : undefined;
			return typeof minutes === 'number' && minutes > 0 ? minutes * 60 * 1000 : undefined;
		});

		const currentUserId = computed(() => usersStore.currentUser?.id);
		// Exposure happens once per user. The local marker reaches the other open tabs through
		// storage events. The callout reaches other browsers.
		const hasSeen = computed(
			() =>
				!isTestMode.value &&
				((currentUserId.value !== undefined && seenStorage.value === currentUserId.value) ||
					usersStore.isCalloutDismissed(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT)),
		);

		// The user settings hold the last modal, so the workflow cards work in every browser.
		const shownWorkflows = computed<UnpublishedWorkflowsReminderShownWorkflow[]>(() =>
			toShownWorkflows(usersStore.currentUser?.settings?.unpublishedWorkflowsReminder),
		);

		/** Puts the last modal into the loaded user settings, as the server stores it. */
		function saveShownLocally(record: ShownRecord) {
			const user = usersStore.currentUser;
			if (!user) return;
			user.settings = { ...user.settings, unpublishedWorkflowsReminder: record };
		}

		/** Keeps the shown workflows and stores the day that another browser opened the modal. */
		function saveLastShownDayLocally(lastShownDay: string) {
			const workflows = shownWorkflows.value.map(
				({ position: _position, ...workflow }) => workflow,
			);
			saveShownLocally({ lastShownDay, workflows });
		}

		/** The rows of the open modal. */
		const modalWorkflows = ref<UnpublishedWorkflowsReminderShownWorkflow[]>([]);
		const modalSurface = ref<UnpublishedWorkflowsReminderSurface>('workflows_list');

		/**
		 * Activity is tracked only for trial users in the experiment. The flag targets new Cloud
		 * instances. The trial check also leaves out paid plans. Control stops after its exposure,
		 * because it never opens the modal. The treatment keeps going for the next modal.
		 */
		const isTrialActive = computed(
			() => cloudPlanStore.userIsTrialing && !cloudPlanStore.trialExpired,
		);

		const isTracking = computed(
			() =>
				experimentVariant.value !== null &&
				isTrialActive.value &&
				(treatmentVariant.value !== null || !hasSeen.value) &&
				currentUserId.value !== undefined,
		);

		/**
		 * The modal opened fewer than the interval days ago, in any browser. The user settings
		 * load with the app, so this needs no request.
		 */
		function wasShownRecently(now = Date.now()): boolean {
			if (isTestMode.value) return false;
			return wasUnpublishedWorkflowsReminderShownRecently(
				usersStore.currentUser?.settings?.unpublishedWorkflowsReminder?.lastShownDay,
				localDay(now),
			);
		}

		const canEvaluate = computed(
			() => isTracking.value && (isTestMode.value || sessionReturn.value !== null),
		);

		function readLastActive(userId: string): number | undefined {
			const [storedUserId, timestamp] = (lastActiveStorage.value ?? '').split(':');
			const value = Number(timestamp);
			return storedUserId === userId && Number.isFinite(value) && value > 0 ? value : undefined;
		}

		/**
		 * Called on app load and on each click or key press. Detects the start of a later session,
		 * then stores the activity time.
		 */
		function noteActivity(now = Date.now()) {
			const userId = currentUserId.value;
			if (!userId || !isTracking.value) return;
			const lastActiveAt = readLastActive(userId);
			sessionReturn.value ??= detectUnpublishedWorkflowsReminderReturn({
				lastActiveAt,
				userCreatedAt: usersStore.currentUser?.createdAt,
				now,
				idleMs: idleMs.value,
			});
			if (
				lastActiveAt === undefined ||
				now - lastActiveAt >= UNPUBLISHED_WORKFLOWS_REMINDER_ACTIVITY_WRITE_INTERVAL_MS
			) {
				lastActiveStorage.value = `${userId}:${now}`;
			}
		}

		/** The reminder workflow with this id, while the treatment and the trial run. */
		function getShownWorkflow(
			workflowId: string,
		): UnpublishedWorkflowsReminderShownWorkflow | undefined {
			if (!treatmentVariant.value || !isTrialActive.value) return undefined;
			return shownWorkflows.value.find((workflow) => workflow.id === workflowId);
		}

		async function markSeen(userId: string) {
			seenStorage.value = userId;
			usersStore.setCalloutDismissed(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT);
			try {
				// This also writes the callout into `currentUser.settings` when they are still null.
				await usersStore.updateUserSettings({
					dismissedCallouts: {
						...usersStore.currentUser?.settings?.dismissedCallouts,
						[UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT]: true,
					},
				});
			} catch {
				// The `checkDone` flag still stops the reminder for this app load.
			}
		}

		/** A check that found no workflow is not repeated for some hours. */
		function wasCheckedRecently(userId: string): boolean {
			if (isTestMode.value) return false;
			const [storedUserId, checkedAt] = (emptyCheckStorage.value ?? '').split(':');
			const elapsedMs = Date.now() - Number(checkedAt);
			return (
				storedUserId === userId &&
				elapsedMs >= 0 &&
				elapsedMs < UNPUBLISHED_WORKFLOWS_REMINDER_EMPTY_RECHECK_HOURS * 60 * 60 * 1000
			);
		}

		/** `statuses` are the rows that the modal shows, or would show in control. */
		function trackExposed(
			surface: UnpublishedWorkflowsReminderSurface,
			eligibleCount: number,
			statuses: Array<UnpublishedWorkflowsReminderCandidate['status']>,
			userActivated: boolean,
		) {
			const variant = experimentVariant.value;
			const trigger = isTestMode.value ? 'test_mode' : sessionReturn.value?.trigger;
			if (!variant || !trigger) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED,
				getExperimentTelemetryPayload(UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT, variant, {
					surface,
					eligible_count: eligibleCount,
					statuses,
					trigger,
					idle_minutes: sessionReturn.value?.idleMinutes ?? null,
					user_activated: userActivated,
				}),
			);
		}

		/**
		 * Decides once per app load whether the user sees the reminder. The first check that finds a
		 * workflow with a finished test run exposes the user, in every arm. Only the treatment
		 * opens the modal, at most once in the interval days.
		 */
		async function evaluate(
			surface: UnpublishedWorkflowsReminderSurface,
			isActive: () => boolean = () => true,
		): Promise<boolean> {
			const userId = currentUserId.value;
			if (checkRunning || checkDone || !canEvaluate.value || !userId || uiStore.isAnyModalOpen) {
				return false;
			}
			if (wasShownRecently()) return false;
			if (wasCheckedRecently(userId)) {
				// This return is used up. The next return after the wait checks again.
				sessionReturn.value = null;
				return false;
			}
			checkRunning = true;
			try {
				return await runCheck(surface, isActive, userId);
			} finally {
				checkRunning = false;
			}
		}

		/** Returns early without `checkDone` when the result is not final, so the next page change tries again. */
		async function runCheck(
			surface: UnpublishedWorkflowsReminderSurface,
			isActive: () => boolean,
			userId: string,
		): Promise<boolean> {
			if (!projectsStore.personalProject) {
				await projectsStore.getPersonalProject().catch(() => undefined);
			}
			const projectId = projectsStore.personalProject?.id;
			// A failed project load is not a check.
			if (!projectId) return false;

			const day = isTestMode.value ? TEST_MODE_DAY : localDay(Date.now());
			let candidates: UnpublishedWorkflowsReminderCandidate[];
			let userActivated: boolean;
			try {
				const response = await fetchUnpublishedWorkflowsReminderCandidates(
					rootStore.restApiContext,
					projectId,
					day,
				);
				// Another browser of the user opened the modal recently.
				if (response.lastShownDay && !isTestMode.value) {
					saveLastShownDayLocally(response.lastShownDay);
					checkDone = true;
					return false;
				}
				candidates = response.workflows;
				userActivated = response.userActivated;
			} catch {
				// A failed check backs off like an empty one, so it does not repeat on every app load.
				emptyCheckStorage.value = `${userId}:${Date.now()}`;
				checkDone = true;
				return false;
			}
			// Without an eligible workflow the user is not exposed. An app load after the recheck delay checks again.
			if (candidates.length === 0) {
				emptyCheckStorage.value = `${userId}:${Date.now()}`;
				checkDone = true;
				return false;
			}

			// A new browser with a fresh save: the user still works in another browser.
			// The activity is stored now, so the next return after the idle time counts.
			if (
				!isTestMode.value &&
				sessionReturn.value?.trigger === 'new_browser' &&
				hasRecentSave(candidates, Date.now(), idleMs.value)
			) {
				sessionReturn.value = null;
				return false;
			}

			// Another modal can open, or the user can leave the surface, during the fetch.
			if (uiStore.isAnyModalOpen || !isActive()) return false;

			checkDone = true;

			const rows = selectUnpublishedWorkflowsReminderWorkflows(candidates).map(
				(workflow, index) => ({
					...workflow,
					position: index + 1,
				}),
			);

			let seenSaved = Promise.resolve();
			if (!hasSeen.value) {
				trackExposed(
					surface,
					candidates.length,
					rows.map((workflow) => workflow.status),
					userActivated,
				);
				seenSaved = markSeen(userId);
			}

			if (!treatmentVariant.value) return false;

			const record: ShownRecord = {
				lastShownDay: day,
				workflows: rows.map(({ id, name, status, updatedAt, testedAt }) => ({
					id,
					name,
					status,
					updatedAt,
					testedAt,
				})),
			};
			saveShownLocally(record);
			// The save of the seen marker replaces the loaded settings with the server copy, so the
			// record is written again after it. Test mode does not send the record to the server,
			// and its far-future day never blocks the next check, so the modal can open again.
			void seenSaved
				.then(async () => {
					saveShownLocally(record);
					if (isTestMode.value) return;
					await markUnpublishedWorkflowsReminderShown(rootStore.restApiContext, projectId, {
						day: record.lastShownDay,
						workflows: record.workflows,
					});
				})
				.catch(() => undefined);
			modalWorkflows.value = rows;
			modalSurface.value = surface;
			uiStore.openModal(UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY);
			return true;
		}

		/**
		 * Loads the current status of the shown workflows, so that the workflow cards show a fix,
		 * a new test or a publish after the modal. Test mode keeps its list only in this page.
		 */
		async function refreshCardStatuses() {
			const record = usersStore.currentUser?.settings?.unpublishedWorkflowsReminder;
			if (
				!treatmentVariant.value ||
				!isTrialActive.value ||
				isTestMode.value ||
				!record ||
				shownWorkflows.value.length === 0
			)
				return;
			if (!projectsStore.personalProject) {
				await projectsStore.getPersonalProject().catch(() => undefined);
			}
			const projectId = projectsStore.personalProject?.id;
			if (!projectId) return;
			try {
				const { workflows } = await fetchUnpublishedWorkflowsReminderStatuses(
					rootStore.restApiContext,
					projectId,
				);
				// The modal can store a new list during the request. Then the new list stays.
				if (usersStore.currentUser?.settings?.unpublishedWorkflowsReminder !== record) return;
				saveShownLocally({ lastShownDay: record.lastShownDay, workflows });
			} catch {
				// The cards keep the statuses from the modal.
			}
		}

		function trackModalViewed() {
			const variant = treatmentVariant.value;
			if (!variant) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_VIEWED_UNPUBLISHED_WORKFLOWS_REMINDER_MODAL,
				getExperimentTelemetryPayload(UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT, variant, {
					surface: modalSurface.value,
					workflow_count: modalWorkflows.value.length,
					statuses: modalWorkflows.value.map((workflow) => workflow.status),
				}),
			);
		}

		function trackModalClosed() {
			const variant = treatmentVariant.value;
			if (!variant) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_CLOSED_UNPUBLISHED_WORKFLOWS_REMINDER_MODAL,
				getExperimentTelemetryPayload(UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT, variant, {
					workflow_count: modalWorkflows.value.length,
				}),
			);
		}

		function trackWorkflowClicked(
			workflow: UnpublishedWorkflowsReminderShownWorkflow,
			source: 'modal' | 'workflows_list',
			destination: 'assistant' | 'editor' | 'publish',
			resumed = false,
		) {
			const variant = treatmentVariant.value;
			if (!variant) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW,
				getExperimentTelemetryPayload(UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT, variant, {
					workflow_id: workflow.id,
					status: workflow.status,
					source,
					position: workflow.position,
					destination,
					resumed,
				}),
			);
		}

		return {
			canEvaluate,
			isTracking,
			noteActivity,
			modalWorkflows,
			getShownWorkflow,
			evaluate,
			refreshCardStatuses,
			trackModalViewed,
			trackModalClosed,
			trackWorkflowClicked,
		};
	},
);
// EOF Experiment cleanup
