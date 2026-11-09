import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { z } from 'zod';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { NPS_SURVEY_MODAL_KEY, TIME } from '@/app/constants';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import {
	MICRO_SURVEYS_FLAG,
	isCalendlyBookingMessage,
	parseMicroSurveysConfig,
	shouldShowFollowUp,
	toBookingEmbedUrl,
	type MicroSurvey,
	type MicroSurveyTrigger,
} from './microSurveys.config';
import {
	trackMicroSurveyDismissed,
	trackMicroSurveyLinkClicked,
	trackMicroSurveyOptedOut,
	trackMicroSurveyResponded,
	trackMicroSurveySessionBooked,
	trackMicroSurveyShown,
	type MicroSurveyInteractiveStage,
} from './microSurveys.telemetry';

export const LOCAL_STORAGE_MICRO_SURVEYS_PREFIX = 'N8N_MICRO_SURVEYS_';

/** Max wait for an open modal to close before the survey gives up. */
export const MICRO_SURVEY_MODAL_WAIT_MS = 60 * TIME.SECOND;
/** The thank-you and opted-out states close by themselves after this time. */
export const MICRO_SURVEY_THANKS_MS = 3 * TIME.SECOND;

export type MicroSurveyStage = MicroSurveyInteractiveStage | 'thanks' | 'opted_out';

function isInteractiveStage(stage: MicroSurveyStage): stage is MicroSurveyInteractiveStage {
	return stage === 'question' || stage === 'follow_up' || stage === 'booking';
}

const historySchema = z.object({
	shown: z.record(z.string(), z.number()),
	lastShownAt: z.number().optional(),
	/** Set when the user asks not to see micro surveys again. */
	optedOutAt: z.number().optional(),
});

type MicroSurveyHistory = z.infer<typeof historySchema>;

function parseHistory(raw: string | null): MicroSurveyHistory {
	if (!raw) return { shown: {} };
	try {
		const result = historySchema.safeParse(JSON.parse(raw));
		if (result.success) return result.data;
	} catch {}
	return { shown: {} };
}

export const useMicroSurveysStore = defineStore('microSurveys', () => {
	const posthog = usePostHog();
	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();

	const activeSurvey = ref<MicroSurvey | null>(null);
	const activeTrigger = ref<MicroSurveyTrigger | null>(null);
	const stage = ref<MicroSurveyStage>('question');
	const selectedScore = ref<number | null>(null);
	/** True after the embedded calendar reports a finished booking. */
	const booked = ref(false);

	let pendingTimer: ReturnType<typeof setTimeout> | undefined;
	let thanksTimer: ReturnType<typeof setTimeout> | undefined;
	let stopModalWatch: (() => void) | undefined;

	const isVisible = computed(() => activeSurvey.value !== null);

	const bookingUrl = computed(() => {
		const url = activeSurvey.value?.followUp?.url;
		return url ? toBookingEmbedUrl(url, window.location.hostname) : null;
	});

	// Prototype: history lives in this browser only. A real version should store
	// it in user settings on the backend, the same way the NPS survey does.
	// Plain localStorage, because the write must be visible to the next read at once.
	function historyKey() {
		return `${LOCAL_STORAGE_MICRO_SURVEYS_PREFIX}${usersStore.currentUserId ?? ''}`;
	}

	function readHistory(): MicroSurveyHistory {
		try {
			return parseHistory(localStorage.getItem(historyKey()));
		} catch {
			return { shown: {} };
		}
	}

	function writeHistory(history: MicroSurveyHistory) {
		try {
			localStorage.setItem(historyKey(), JSON.stringify(history));
		} catch {}
	}

	function isNpsSurveyOpen(): boolean {
		return uiStore.modalsById[NPS_SURVEY_MODAL_KEY]?.open === true;
	}

	function pickSurvey(trigger: MicroSurveyTrigger): MicroSurvey | undefined {
		if (!posthog.getVariant(MICRO_SURVEYS_FLAG)) return undefined;
		if (!settingsStore.isTelemetryEnabled || settingsStore.isCanvasOnly) return undefined;
		if (!usersStore.currentUserId) return undefined;

		const config = parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG));
		const history = readHistory();
		if (history.optedOutAt) return undefined;

		const cooldownMs = config.cooldownDays * TIME.DAY;
		if (history.lastShownAt && Date.now() - history.lastShownAt < cooldownMs) return undefined;

		return config.surveys.find(
			(survey) => survey.trigger === trigger && history.shown[survey.id] === undefined,
		);
	}

	function clearPending() {
		if (pendingTimer) clearTimeout(pendingTimer);
		pendingTimer = undefined;
		stopModalWatch?.();
		stopModalWatch = undefined;
	}

	function show(survey: MicroSurvey, trigger: MicroSurveyTrigger) {
		// Never stack a micro survey on top of the NPS survey.
		if (isNpsSurveyOpen()) return;

		const history = readHistory();
		const now = Date.now();
		writeHistory({ ...history, shown: { ...history.shown, [survey.id]: now }, lastShownAt: now });

		activeSurvey.value = survey;
		activeTrigger.value = trigger;
		stage.value = 'question';
		selectedScore.value = null;
		trackMicroSurveyShown(survey.id, trigger);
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
			},
		);
	}

	/** Call after a user action. Shows the matching survey, if one applies. */
	function trigger(name: MicroSurveyTrigger) {
		if (activeSurvey.value || pendingTimer || stopModalWatch) return;

		const survey = pickSurvey(name);
		if (!survey) return;

		pendingTimer = setTimeout(() => {
			pendingTimer = undefined;
			showWhenModalsClose(survey, name);
		}, survey.delayMs);
	}

	function onBookingMessage(event: MessageEvent) {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || selectedScore.value === null) return;
		if (stage.value !== 'booking' || booked.value || !isCalendlyBookingMessage(event)) return;

		booked.value = true;
		trackMicroSurveySessionBooked(survey.id, surveyTrigger, selectedScore.value);
	}

	function stopBookingListener() {
		window.removeEventListener('message', onBookingMessage);
	}

	function close() {
		if (thanksTimer) clearTimeout(thanksTimer);
		thanksTimer = undefined;
		stopBookingListener();
		booked.value = false;
		activeSurvey.value = null;
		activeTrigger.value = null;
		selectedScore.value = null;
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

		stage.value = 'thanks';
		thanksTimer = setTimeout(close, MICRO_SURVEY_THANKS_MS);
	}

	/** Shows the booking screen with the embedded calendar. */
	function openBooking() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey?.followUp || !surveyTrigger || selectedScore.value === null) return;
		if (stage.value !== 'follow_up') return;

		trackMicroSurveyLinkClicked(survey.id, surveyTrigger, selectedScore.value);
		stage.value = 'booking';
		window.addEventListener('message', onBookingMessage);
	}

	function backToOffer() {
		if (stage.value !== 'booking' || booked.value) return;
		stopBookingListener();
		stage.value = 'follow_up';
	}

	/** Fallback for when the booking page cannot load in the iframe. */
	function openBookingInNewTab() {
		const url = activeSurvey.value?.followUp?.url;
		if (url) window.open(url, '_blank', 'noopener,noreferrer');
	}

	/** Stops all micro surveys for this user. */
	function optOut() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (!survey || !surveyTrigger || !isInteractiveStage(stage.value)) return;

		trackMicroSurveyOptedOut(survey.id, surveyTrigger, stage.value);
		writeHistory({ ...readHistory(), optedOutAt: Date.now() });

		stopBookingListener();
		stage.value = 'opted_out';
		thanksTimer = setTimeout(close, MICRO_SURVEY_THANKS_MS);
	}

	function dismiss() {
		const survey = activeSurvey.value;
		const surveyTrigger = activeTrigger.value;
		if (survey && surveyTrigger && !booked.value && isInteractiveStage(stage.value)) {
			trackMicroSurveyDismissed(survey.id, surveyTrigger, stage.value);
		}
		close();
	}

	function reset() {
		clearPending();
		close();
	}

	return {
		activeSurvey,
		stage,
		selectedScore,
		booked,
		bookingUrl,
		isVisible,
		trigger,
		respond,
		openBooking,
		backToOffer,
		openBookingInNewTab,
		optOut,
		dismiss,
		reset,
	};
});
