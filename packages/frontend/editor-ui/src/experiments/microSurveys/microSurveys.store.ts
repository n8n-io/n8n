import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import type { MicroSurveysState } from 'n8n-workflow';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { NPS_SURVEY_MODAL_KEY, TIME } from '@/app/constants';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import { onTelemetryTrack } from '@/app/plugins/telemetry/trackListeners';
import {
	MICRO_SURVEYS_FLAG,
	MICRO_SURVEY_FEEDBACK_MAX_LENGTH,
	matchesTriggerProperties,
	parseMicroSurveysConfig,
	shouldShowFollowUp,
	type MicroSurvey,
	type MicroSurveyTrigger,
} from './microSurveys.config';
import {
	trackMicroSurveyDismissed,
	trackMicroSurveyFeedbackSent,
	trackMicroSurveyLinkClicked,
	trackMicroSurveyOpened,
	trackMicroSurveyOptedOut,
	trackMicroSurveyResponded,
	trackMicroSurveyShown,
	type MicroSurveyInteractiveStage,
} from './microSurveys.telemetry';

/** Max wait for an open modal to close before the survey gives up. */
export const MICRO_SURVEY_MODAL_WAIT_MS = 60 * TIME.SECOND;
/** The thank-you and opted-out states close by themselves after this time. */
export const MICRO_SURVEY_THANKS_MS = 3 * TIME.SECOND;
/** The small closed prompt goes away by itself when the user ignores it this long. */
export const MICRO_SURVEY_NUDGE_MS = 20 * TIME.SECOND;

export type MicroSurveyStage = MicroSurveyInteractiveStage | 'thanks' | 'opted_out';

function isInteractiveStage(stage: MicroSurveyStage): stage is MicroSurveyInteractiveStage {
	return stage === 'nudge' || stage === 'question' || stage === 'follow_up' || stage === 'booking';
}

type MicroSurveyHistory = MicroSurveysState & { shown: Record<string, number> };

export const useMicroSurveysStore = defineStore('microSurveys', () => {
	const posthog = usePostHog();
	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();

	const activeSurvey = ref<MicroSurvey | null>(null);
	const activeTrigger = ref<MicroSurveyTrigger | null>(null);
	const stage = ref<MicroSurveyStage>('nudge');
	const selectedScore = ref<number | null>(null);

	let pendingTimer: ReturnType<typeof setTimeout> | undefined;
	let closeTimer: ReturnType<typeof setTimeout> | undefined;
	let stopModalWatch: (() => void) | undefined;
	let writeQueue: Promise<void> = Promise.resolve();

	const isVisible = computed(() => activeSurvey.value !== null);

	// History is saved per user in the user settings on the server, so the
	// opt-out and the cooldown apply in every browser.
	function readHistory(): MicroSurveyHistory {
		const state = usersStore.currentUser?.settings?.microSurveys;
		return { ...state, shown: { ...state?.shown } };
	}

	function writeHistory(history: MicroSurveyHistory) {
		const user = usersStore.currentUser;
		if (!user) return;

		// Write locally first, so the next read sees the change before the request ends.
		user.settings = { ...user.settings, microSurveys: history };

		// One request at a time, so an older write never lands after a newer one.
		writeQueue = writeQueue
			.then(async () => await usersStore.updateUserSettings({ microSurveys: history }))
			.catch(() => {});
	}

	function isNpsSurveyOpen(): boolean {
		return uiStore.modalsById[NPS_SURVEY_MODAL_KEY]?.open === true;
	}

	/** Returns the survey to show, or the reason why no survey applies. */
	function pickSurvey(
		trigger: MicroSurveyTrigger,
		properties?: Record<string, unknown>,
	): MicroSurvey | string {
		if (!posthog.getVariant(MICRO_SURVEYS_FLAG)) return `flag "${MICRO_SURVEYS_FLAG}" is off`;
		if (!settingsStore.isTelemetryEnabled) return 'telemetry is disabled';
		if (settingsStore.isCanvasOnly) return 'canvas-only mode';
		if (!usersStore.currentUserId) return 'no signed-in user';
		// Enterprise customers expect to control what their staff see. Left out for now.
		if (settingsStore.isEnterprisePlan) return 'Enterprise plan';

		const config = parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG));
		const history = readHistory();
		if (history.optedOutAt) return 'the user opted out';

		const cooldownMs = config.cooldownDays * TIME.DAY;
		if (history.lastShownAt && Date.now() - history.lastShownAt < cooldownMs) {
			return `cooldown of ${config.cooldownDays} days is still running`;
		}

		const forTrigger = config.surveys.filter(
			(survey) => survey.trigger === trigger && matchesTriggerProperties(survey, properties),
		);
		if (forTrigger.length === 0) return `the flag payload has no valid survey for "${trigger}"`;

		return (
			forTrigger.find((survey) => history.shown[survey.id] === undefined) ??
			`every survey for "${trigger}" was already shown to this user`
		);
	}

	// Local development only: say why a survey did not show, so testing is not guesswork.
	function logSkip(reason: string) {
		if (import.meta.env.DEV) console.info(`[micro surveys] Not shown: ${reason}`);
	}

	function clearPending() {
		if (pendingTimer) clearTimeout(pendingTimer);
		pendingTimer = undefined;
		stopModalWatch?.();
		stopModalWatch = undefined;
	}

	function show(survey: MicroSurvey, trigger: MicroSurveyTrigger) {
		// Never stack a micro survey on top of the NPS survey.
		if (isNpsSurveyOpen()) {
			logSkip('the NPS survey is open');
			return;
		}

		const history = readHistory();
		const now = Date.now();
		writeHistory({ ...history, shown: { ...history.shown, [survey.id]: now }, lastShownAt: now });

		activeSurvey.value = survey;
		activeTrigger.value = trigger;
		stage.value = 'nudge';
		selectedScore.value = null;
		trackMicroSurveyShown(survey.id, trigger);

		closeTimer = setTimeout(() => {
			if (stage.value !== 'nudge') return;
			trackMicroSurveyDismissed(survey.id, trigger, 'nudge', 'timed_out');
			close();
		}, MICRO_SURVEY_NUDGE_MS);
	}

	function showWhenModalsClose(survey: MicroSurvey, trigger: MicroSurveyTrigger) {
		if (!uiStore.isAnyModalOpen) {
			show(survey, trigger);
			return;
		}

		const giveUpAt = Date.now() + MICRO_SURVEY_MODAL_WAIT_MS;
		stopModalWatch = watch(
			() => uiStore.isAnyModalOpen,
			(open) => {
				if (open) return;
				clearPending();
				if (Date.now() <= giveUpAt) show(survey, trigger);
				else logSkip('a dialog stayed open for more than 60 seconds');
			},
		);
	}

	/**
	 * Call after a user action. Shows the matching survey, if one applies.
	 * `properties` are the event properties, checked against `triggerProperties`.
	 */
	function trigger(name: MicroSurveyTrigger, properties?: Record<string, unknown>) {
		if (activeSurvey.value || pendingTimer || stopModalWatch) {
			logSkip('another micro survey is open or waiting');
			return;
		}

		const survey = pickSurvey(name, properties);
		if (typeof survey === 'string') {
			logSkip(survey);
			return;
		}

		pendingTimer = setTimeout(() => {
			pendingTimer = undefined;
			showWhenModalsClose(survey, name);
		}, survey.delayMs);
	}

	function close() {
		if (closeTimer) clearTimeout(closeTimer);
		closeTimer = undefined;
		activeSurvey.value = null;
		activeTrigger.value = null;
		selectedScore.value = null;
		stage.value = 'nudge';
	}

	function finish(nextStage: 'thanks' | 'opted_out') {
		if (closeTimer) clearTimeout(closeTimer);
		stage.value = nextStage;
		closeTimer = setTimeout(close, MICRO_SURVEY_THANKS_MS);
	}

	/** Opens the question from the small closed prompt. */
	function open() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || stage.value !== 'nudge') return;

		if (closeTimer) clearTimeout(closeTimer);
		closeTimer = undefined;
		trackMicroSurveyOpened(survey.id, surveyTrigger);
		stage.value = 'question';
	}

	function respond(score: number) {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || stage.value !== 'question') return;

		selectedScore.value = score;
		trackMicroSurveyResponded(survey.id, surveyTrigger, score, survey.scale);

		if (shouldShowFollowUp(survey, score)) {
			stage.value = 'follow_up';
			return;
		}

		finish('thanks');
	}

	/**
	 * Sends the written feedback from the follow-up screen. Empty text does nothing.
	 * A survey with a booking link then offers a call, one ask at a time.
	 */
	function sendFeedback(text: string) {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || selectedScore.value === null) return;
		if (stage.value !== 'follow_up') return;

		const feedback = text.trim().slice(0, MICRO_SURVEY_FEEDBACK_MAX_LENGTH);
		if (!feedback) return;

		trackMicroSurveyFeedbackSent(survey.id, surveyTrigger, selectedScore.value, feedback);
		if (survey.followUp?.url) {
			stage.value = 'booking';
			return;
		}
		finish('thanks');
	}

	/**
	 * Opens the booking page in a new tab, so no third party loads inside n8n
	 * before the user chooses to book.
	 */
	function openBooking() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		const url = survey?.followUp?.url;
		if (!survey || !url || !surveyTrigger || selectedScore.value === null) return;
		if (stage.value !== 'booking') return;

		trackMicroSurveyLinkClicked(survey.id, surveyTrigger, selectedScore.value);
		window.open(url, '_blank', 'noopener,noreferrer');
		finish('thanks');
	}

	/** Stops all micro surveys for this user. */
	function optOut() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || !isInteractiveStage(stage.value)) return;

		trackMicroSurveyOptedOut(survey.id, surveyTrigger, stage.value);
		writeHistory({ ...readHistory(), optedOutAt: Date.now() });
		finish('opted_out');
	}

	function dismiss() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (survey && surveyTrigger && isInteractiveStage(stage.value)) {
			trackMicroSurveyDismissed(survey.id, surveyTrigger, stage.value, 'closed');
		}
		close();
	}

	function reset() {
		clearPending();
		close();
	}

	// Event triggers: a survey whose `trigger` is a telemetry event name shows
	// after that event. Only checks events that some survey in the payload uses.
	onTelemetryTrack((eventName, properties) => {
		if (eventName.includes('micro survey')) return;
		if (!posthog.getVariant(MICRO_SURVEYS_FLAG)) return;

		const config = parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG));
		if (!config.surveys.some((survey) => survey.trigger === eventName)) return;

		trigger(eventName, properties);
	});

	return {
		activeSurvey,
		stage,
		selectedScore,
		isVisible,
		trigger,
		open,
		respond,
		sendFeedback,
		openBooking,
		optOut,
		dismiss,
		reset,
	};
});

/**
 * Entry point for product code. A survey problem must never break the action
 * that triggers it, such as a publish.
 */
export function triggerMicroSurvey(trigger: MicroSurveyTrigger) {
	try {
		useMicroSurveysStore().trigger(trigger);
	} catch {}
}
