import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { STORES } from '@n8n/stores';
import type { MicroSurveysState } from 'n8n-workflow';
import { loginCurrentUser } from '@n8n/rest-api-client/api/users';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { NPS_SURVEY_MODAL_KEY, TIME } from '@/app/constants';
import { MICRO_SURVEYS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import { onTelemetryTrack } from '@/app/plugins/telemetry/trackListeners';
import {
	MICRO_SURVEY_FEEDBACK_MAX_LENGTH,
	MICRO_SURVEY_OTHER_CHOICE,
	N8N_OPENED_TRIGGER,
	isStepVisible,
	isVersionAtLeast,
	isSalesLedPlan,
	isWithinDates,
	sampleBucket,
	matchesTriggerProperties,
	parseMicroSurveysConfig,
	type MicroSurvey,
	type MicroSurveyAnswers,
	type MicroSurveyStep,
	type MicroSurveyTrigger,
} from '@/experiments/microSurveys/microSurveys.config';
import {
	trackMicroSurveyChoiceAnswered,
	trackMicroSurveyCompleted,
	trackMicroSurveyDismissed,
	trackMicroSurveyFeedbackSent,
	trackMicroSurveyLinkClicked,
	trackMicroSurveyOptedOut,
	trackMicroSurveyResponded,
	trackMicroSurveyShown,
	type MicroSurveyTelemetryStage,
} from '@/experiments/microSurveys/microSurveys.telemetry';

/**
 * PostHog flag that carries the micro survey definitions in its payload.
 * The survey builder writes the payload. A new survey needs no release.
 */
const MICRO_SURVEYS_FLAG = MICRO_SURVEYS_EXPERIMENT.name;

/** Max wait for an open modal to close before the survey gives up. */
export const MICRO_SURVEY_MODAL_WAIT_MS = 60 * TIME.SECOND;
/** The thank-you and opted-out states close by themselves after this time. */
export const MICRO_SURVEY_THANKS_MS = 3 * TIME.SECOND;
/** The card closes by itself when the user does not touch it for this long. */
export const MICRO_SURVEY_IGNORED_MS = 60 * TIME.SECOND;
/** "Experienced users only" skips accounts younger than this. */
export const MICRO_SURVEY_EXPERIENCED_ACCOUNT_AGE_MS = 30 * TIME.DAY;
/** The user settings on the server keep at most this many shown surveys. */
export const MICRO_SURVEY_MAX_SHOWN = 200;
/** The user settings on the server keep at most this many senders per list. */
export const MICRO_SURVEY_MAX_SENDERS = 20;

/** 'step' is a survey step. 'thanks' and 'opted_out' are closing messages. */
export type MicroSurveyStage = 'step' | 'thanks' | 'opted_out';

/**
 * n8n's error messages are toasts that stay until the user closes them. A survey
 * never starts while one shows: the user is busy with a problem.
 */
function isErrorMessageVisible(): boolean {
	return document.querySelector('.el-notification .el-notification--error') !== null;
}

type MicroSurveyHistory = MicroSurveysState & { shown: Record<string, number> };

type SignedInUser = NonNullable<ReturnType<typeof useUsersStore>['currentUser']>;

/** Keeps the most recent entries, so the list stays inside the server limit. */
function keepNewest(entries: Record<string, number>, max: number): Record<string, number> {
	return Object.fromEntries(
		Object.entries(entries)
			.sort(([, a], [, b]) => b - a)
			.slice(0, max),
	);
}

/**
 * The server rejects a history over its limits, and each save sends the whole
 * history. So one save over a limit would make every later save fail, opt-outs
 * included. The oldest "shown" and cooldown entries go first. Opt-outs are never
 * dropped: a new sender's opt-out is skipped instead, which keeps the others.
 */
function fitServerLimits(history: MicroSurveyHistory): MicroSurveyHistory {
	const optedOutBy = history.optedOutBy;
	return {
		...history,
		shown: keepNewest(history.shown, MICRO_SURVEY_MAX_SHOWN),
		...(history.lastShownBy && {
			lastShownBy: keepNewest(history.lastShownBy, MICRO_SURVEY_MAX_SENDERS),
		}),
		...(optedOutBy && {
			optedOutBy: Object.fromEntries(Object.entries(optedOutBy).slice(0, MICRO_SURVEY_MAX_SENDERS)),
		}),
	};
}

/** Keeps every key of both lists, with the later time where both have one. */
function latestOf(
	a: Record<string, number> | undefined,
	b: Record<string, number> | undefined,
): Record<string, number> | undefined {
	if (!a || !b) return a ?? b;
	const merged = { ...a };
	for (const [key, time] of Object.entries(b)) merged[key] = Math.max(merged[key] ?? time, time);
	return merged;
}

/**
 * Adds the history that is saved on the server to the history of this tab. Another
 * tab can save a change after this tab loaded, for example an opt-out. Without the
 * merge, this tab would replace that change with its older copy.
 */
export function mergeHistories(
	saved: MicroSurveysState | undefined,
	next: MicroSurveyHistory,
): MicroSurveyHistory {
	const lastShownBy = latestOf(saved?.lastShownBy, next.lastShownBy);
	const optedOutBy = latestOf(saved?.optedOutBy, next.optedOutBy);
	return {
		shown: latestOf(saved?.shown, next.shown) ?? {},
		...(lastShownBy && { lastShownBy }),
		...(optedOutBy && { optedOutBy }),
	};
}

export const useMicroSurveysStore = defineStore(STORES.EXPERIMENT_MICRO_SURVEYS, () => {
	const posthog = usePostHog();
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();

	const activeSurvey = ref<MicroSurvey | null>(null);
	// Stryker disable next-line StringLiteral: show() sets the stage before anything reads it.
	const stage = ref<MicroSurveyStage>('step');
	/** Index of the current step in `activeSurvey.steps`. */
	const stepIndex = ref(0);
	/** Answers so far, by step number (from 1). Decide which steps show. */
	const answers = ref<MicroSurveyAnswers>({});
	/** Steps the user has seen in the open survey, for the completed event. */
	let stepsSeen = 0;

	let pendingTimer: ReturnType<typeof setTimeout> | undefined;
	let closeTimer: ReturnType<typeof setTimeout> | undefined;
	let stopModalWatch: (() => void) | undefined;
	let writeQueue: Promise<void> = Promise.resolve();

	const isVisible = computed(() => activeSurvey.value !== null);

	const currentStep = computed<MicroSurveyStep | null>(() =>
		stage.value === 'step' ? (activeSurvey.value?.steps[stepIndex.value] ?? null) : null,
	);

	/**
	 * True when the current step is the last one this user will see. A later step
	 * that depends on the current answer could still show, so it counts as next.
	 */
	const isLastStep = computed(() => {
		const survey = activeSurvey.value;
		if (!survey || stage.value !== 'step') return false;
		const current = stepIndex.value + 1;
		const dependsOnCurrent = survey.steps.some((step) => step.showIf?.step === current);
		return !dependsOnCurrent && nextVisibleIndex(survey, stepIndex.value) === null;
	});

	function context() {
		// pickSurvey only picks surveys whose trigger is the one that happened.
		const survey = activeSurvey.value;
		return survey ? { surveyId: survey.id, trigger: survey.trigger, sender: survey.sender } : null;
	}

	function telemetryStage(): MicroSurveyTelemetryStage | null {
		return currentStep.value?.type ?? null;
	}

	/** Most recent score before the current step, for the answer events. */
	function lastScore(): number | undefined {
		const scored = Object.entries(answers.value)
			.filter((entry): entry is [string, number] => typeof entry[1] === 'number')
			.sort(([a], [b]) => Number(b) - Number(a));
		return scored[0]?.[1];
	}

	function nextVisibleIndex(survey: MicroSurvey, from: number): number | null {
		for (let index = from + 1; index < survey.steps.length; index++) {
			if (isStepVisible(survey.steps[index], answers.value)) return index;
		}
		return null;
	}

	// History is saved per user in the user settings on the server, so the
	// opt-out and the cooldown apply in every browser.
	function readHistory(): MicroSurveyHistory {
		const state = usersStore.currentUser?.settings?.microSurveys;
		return { ...state, shown: { ...state?.shown } };
	}

	function writeHistory(next: MicroSurveyHistory) {
		const user = usersStore.currentUser;
		if (!user) return;
		const history = fitServerLimits(next);

		// Write locally first, so the next read sees the change before the request ends.
		user.settings = { ...user.settings, microSurveys: history };

		// One request at a time, so an older write never lands after a newer one.
		// A write that waits past a sign-out must not land on the next user.
		// Each write first reads the saved history, so a change from another tab stays.
		writeQueue = writeQueue
			.then(async () => {
				if (usersStore.currentUserId !== user.id) return;
				const saved = await loginCurrentUser(rootStore.restApiContext);
				// Stryker disable next-line OptionalChaining: with no user, saved.id throws, and the catch also skips the save.
				if (usersStore.currentUserId !== user.id || saved?.id !== user.id) return;
				const merged = fitServerLimits(mergeHistories(saved.settings?.microSurveys, history));
				await usersStore.updateUserSettings({ microSurveys: merged });
			})
			.catch(warnSaveFailed);
	}

	/**
	 * Test mode repeats surveys, so a researcher can demo one many times on a local
	 * instance. Development builds only: a production payload can never turn it on.
	 */
	function isTestMode(): boolean {
		if (!import.meta.env.DEV) return false;
		return parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG)).testMode;
	}

	/** Account at least 30 days old, and at least one successful workflow (activated). */
	function isExperiencedUser(user: SignedInUser): boolean {
		if (!user.createdAt || user.settings?.userActivated !== true) return false;
		return Date.now() - Date.parse(user.createdAt) >= MICRO_SURVEY_EXPERIENCED_ACCOUNT_AGE_MS;
	}

	/** Days since the account was created, or null when it is unknown. */
	function accountAgeDays(user: SignedInUser): number | null {
		if (!user.createdAt) return null;
		return (Date.now() - Date.parse(user.createdAt)) / TIME.DAY;
	}

	/** The audience filters a survey sets: role, hosting, plan, account and version. */
	function matchesAudience(survey: MicroSurvey, user: SignedInUser): boolean {
		if (survey.roles && !survey.roles.some((role) => user.role === `global:${role}`)) {
			return false;
		}
		if (survey.hosting) {
			const hosting = settingsStore.isCloudDeployment ? 'cloud' : 'self-hosted';
			if (survey.hosting !== hosting) return false;
		}
		if (survey.plans) {
			const plan = settingsStore.planName.toLowerCase();
			if (!survey.plans.some((name) => name.toLowerCase() === plan)) return false;
		}
		if (survey.minAccountAgeDays !== undefined || survey.maxAccountAgeDays !== undefined) {
			const age = accountAgeDays(user);
			if (age === null) return false;
			if (age < (survey.minAccountAgeDays ?? 0) || age > (survey.maxAccountAgeDays ?? Infinity)) {
				return false;
			}
		}
		if (survey.activated !== undefined) {
			const activated = user.settings?.userActivated === true;
			if (activated !== survey.activated) return false;
		}
		if (survey.minVersion && !isVersionAtLeast(rootStore.versionCli, survey.minVersion)) {
			return false;
		}
		// The bucket is from 0 to 99, so a survey without a share reaches everyone.
		const userKey = `${rootStore.instanceId}#${user.id}`;
		if (sampleBucket(userKey, survey.id) >= (survey.samplePercent ?? 100)) return false;
		return true;
	}

	function isNpsSurveyOpen(): boolean {
		// Stryker disable next-line OptionalChaining: guards a modal that is not registered yet.
		return uiStore.modalsById[NPS_SURVEY_MODAL_KEY]?.open === true;
	}

	// Stryker disable StringLiteral: the reason text only feeds the development log.
	/** Returns the survey to show, or the reason why no survey applies. */
	function pickSurvey(
		trigger: MicroSurveyTrigger,
		properties?: Record<string, unknown>,
	): MicroSurvey | string {
		if (!posthog.isFeatureEnabled(MICRO_SURVEYS_FLAG)) return `flag "${MICRO_SURVEYS_FLAG}" is off`;
		if (!settingsStore.isTelemetryEnabled) return 'telemetry is disabled';
		if (settingsStore.isCanvasOnly) return 'canvas-only mode';
		const user = usersStore.currentUser;
		if (!user) return 'no signed-in user';
		// Stryker disable next-line ConditionalExpression: show() checks again before it shows.
		if (isErrorMessageVisible()) return 'an error message is on screen';

		const config = parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG));
		// Test mode reads an empty history, so opt-outs, the cooldown and "already shown" never apply.
		const testMode = isTestMode();
		const history: MicroSurveyHistory = testMode ? { shown: {} } : readHistory();

		const forTrigger = config.surveys.filter(
			(survey) => survey.trigger === trigger && matchesTriggerProperties(survey, properties),
		);
		// Stryker disable next-line ConditionalExpression: only the log reason differs; nothing is eligible.
		if (forTrigger.length === 0) return `the flag payload has no valid survey for "${trigger}"`;

		// Each sender has its own cooldown: a research survey never delays a CS message,
		// and a CS message never delays a research survey.
		const cooldownMs = config.cooldownDays * TIME.DAY;
		const isCoolingDown = (sender: string) => {
			return Date.now() - (history.lastShownBy?.[sender] ?? 0) < cooldownMs;
		};

		const eligible = forTrigger.filter((survey) => {
			// A test send shows only on the listed instances, and it skips the audience
			// rules, so the tester sees exactly what users will see.
			if (survey.testInstances) {
				return (
					survey.testInstances.includes(rootStore.instanceId) &&
					history.optedOutBy?.[survey.sender] === undefined &&
					isWithinDates(survey)
				);
			}
			return (
				// Enterprise, Embed and OEM customers expect to control what their staff
				// see, so a survey reaches them only when it says so.
				(!isSalesLedPlan(settingsStore.planName) || survey.includeEnterprise) &&
				// Test mode skips this rule, so a new local account can still demo a survey.
				(!survey.experiencedUsersOnly || testMode || isExperiencedUser(user)) &&
				(testMode || matchesAudience(survey, user)) &&
				history.optedOutBy?.[survey.sender] === undefined &&
				!isCoolingDown(survey.sender) &&
				isWithinDates(survey) &&
				(!survey.audienceFlag || posthog.isFeatureEnabled(survey.audienceFlag))
			);
		});
		// Stryker disable next-line ConditionalExpression,BlockStatement: only the log reason differs; find() returns nothing.
		if (eligible.length === 0) {
			return `no survey for "${trigger}" fits this user (test instances, Enterprise, experienced users, role, hosting, plan, account age, activation, version, sample, sender opt-out, sender cooldown of ${config.cooldownDays} days, dates or audience flag)`;
		}

		return (
			eligible.find((survey) => history.shown[survey.id] === undefined) ??
			`every survey for "${trigger}" was already shown to this user`
		);
	}
	// Stryker restore StringLiteral

	// Local development only: say why a survey did not show, so testing is not guesswork.
	// Stryker disable all: development log only.
	function logSkip(reason: string) {
		if (import.meta.env.DEV) console.info(`[micro surveys] Not shown: ${reason}`);
	}

	function warnSaveFailed(error: unknown) {
		if (import.meta.env.DEV) console.warn('[micro surveys] Could not save history', error);
	}
	// Stryker restore all

	function clearPending() {
		clearTimeout(pendingTimer);
		pendingTimer = undefined;
		stopModalWatch?.();
		stopModalWatch = undefined;
	}

	function show(survey: MicroSurvey) {
		// Never stack a micro survey on top of the NPS survey.
		if (isNpsSurveyOpen()) {
			// Stryker disable next-line StringLiteral,CallExpression: development log only.
			logSkip('the NPS survey is open');
			return;
		}
		// An error can appear during the delay, so check again right before showing.
		if (isErrorMessageVisible()) {
			// Stryker disable next-line StringLiteral,CallExpression: development log only.
			logSkip('an error message is on screen');
			return;
		}

		if (!isTestMode()) {
			const history = readHistory();
			const now = Date.now();
			writeHistory({
				...history,
				shown: { ...history.shown, [survey.id]: now },
				// A test send never delays the real survey from the same sender.
				...(!survey.testInstances && {
					lastShownBy: { ...history.lastShownBy, [survey.sender]: now },
				}),
			});
		}

		// The first question shows straight away, with no extra click before it.
		activeSurvey.value = survey;
		stage.value = 'step';
		stepIndex.value = 0;
		stepsSeen = 1;
		answers.value = {};
		trackMicroSurveyShown({ surveyId: survey.id, trigger: survey.trigger, sender: survey.sender });

		closeTimer = setTimeout(() => {
			const ctx = context();
			const ignoredStage = telemetryStage();
			// Stryker disable next-line ConditionalExpression,LogicalOperator: the timer only runs while a step is open.
			if (ctx && ignoredStage) {
				trackMicroSurveyDismissed(ctx, ignoredStage, stepIndex.value + 1, 'timed_out');
			}
			close();
		}, MICRO_SURVEY_IGNORED_MS);
	}

	function showWhenModalsClose(survey: MicroSurvey) {
		if (!uiStore.isAnyModalOpen) {
			show(survey);
			return;
		}

		const giveUpAt = Date.now() + MICRO_SURVEY_MODAL_WAIT_MS;
		stopModalWatch = watch(
			() => uiStore.isAnyModalOpen,
			(open) => {
				// Stryker disable next-line ConditionalExpression: the watch starts with a dialog open, so it only fires on close.
				if (open) return;
				clearPending();
				if (Date.now() > giveUpAt) {
					// Stryker disable next-line StringLiteral,CallExpression: development log only.
					logSkip('a dialog stayed open for more than 60 seconds');
					return;
				}
				show(survey);
			},
		);
	}

	/**
	 * Call after a user action. Shows the matching survey, if one applies.
	 * `properties` are the event properties, checked against `triggerProperties`.
	 */
	function trigger(name: MicroSurveyTrigger, properties?: Record<string, unknown>) {
		if (activeSurvey.value || pendingTimer || stopModalWatch) {
			// Stryker disable next-line StringLiteral,CallExpression: development log only.
			logSkip('another micro survey is open or waiting');
			return;
		}

		const survey = pickSurvey(name, properties);
		if (typeof survey === 'string') {
			// Stryker disable next-line CallExpression: development log only.
			logSkip(survey);
			return;
		}

		pendingTimer = setTimeout(() => {
			pendingTimer = undefined;
			showWhenModalsClose(survey);
		}, survey.delayMs);
	}

	function close() {
		clearTimeout(closeTimer);
		closeTimer = undefined;
		activeSurvey.value = null;
		// Stryker disable next-line StringLiteral: show() sets the stage again.
		stage.value = 'step';
		stepIndex.value = 0;
		answers.value = {};
	}

	function finish(nextStage: 'thanks' | 'opted_out') {
		clearTimeout(closeTimer);
		stage.value = nextStage;
		closeTimer = setTimeout(close, MICRO_SURVEY_THANKS_MS);
	}

	/** The user touched the card, so it no longer closes by itself. */
	function interact() {
		if (stage.value !== 'step') return;
		clearTimeout(closeTimer);
		closeTimer = undefined;
	}

	/** Moves to the next step this user should see, or ends the survey. */
	function advance() {
		const survey = activeSurvey.value;
		// Stryker disable next-line ConditionalExpression: every caller checks for an open survey first.
		if (!survey) return;
		interact();
		const next = nextVisibleIndex(survey, stepIndex.value);
		if (next === null) {
			// The user went through every step that applied to them.
			const ctx = context();
			// Stryker disable next-line ConditionalExpression: a survey is open here, so ctx is set.
			if (ctx) trackMicroSurveyCompleted(ctx, stepsSeen);
			finish('thanks');
			return;
		}
		stepIndex.value = next;
		stepsSeen++;
	}

	function respond(score: number) {
		const ctx = context();
		const step = currentStep.value;
		if (!ctx || step?.type !== 'scale') return;
		if (!Number.isInteger(score) || score < step.start || score > step.scale) return;

		const stepNumber = stepIndex.value + 1;
		answers.value = { ...answers.value, [stepNumber]: score };
		trackMicroSurveyResponded(ctx, stepNumber, score, { start: step.start, scale: step.scale });
		advance();
	}

	/**
	 * Answers the current choice question with the picked options, or with
	 * MICRO_SURVEY_OTHER_CHOICE for "Other". Picks that are not options do nothing.
	 */
	function respondChoice(picked: string[]) {
		const ctx = context();
		const step = currentStep.value;
		if (!ctx || step?.type !== 'choice') return;

		// Stryker disable next-line ArrayDeclaration: a made-up extra option is never a real pick.
		const allowed = [...step.options, ...(step.other ? [MICRO_SURVEY_OTHER_CHOICE] : [])];
		const choices = [...new Set(picked)];
		if (choices.length === 0 || choices.some((choice) => !allowed.includes(choice))) return;
		if (!step.multiple && choices.length > 1) return;

		const stepNumber = stepIndex.value + 1;
		// Lose the order the user clicked in, so every answer lists options alike.
		const ordered = allowed.filter((choice) => choices.includes(choice));
		answers.value = { ...answers.value, [stepNumber]: ordered };
		trackMicroSurveyChoiceAnswered(
			ctx,
			stepNumber,
			{
				choices: ordered.filter((choice) => choice !== MICRO_SURVEY_OTHER_CHOICE),
				other: ordered.includes(MICRO_SURVEY_OTHER_CHOICE),
				multiple: step.multiple,
			},
			lastScore(),
		);
		advance();
	}

	/** Answers the current open question. Empty text does nothing. */
	function submitText(text: string) {
		const ctx = context();
		if (!ctx || currentStep.value?.type !== 'text') return;

		const feedback = text.trim().slice(0, MICRO_SURVEY_FEEDBACK_MAX_LENGTH);
		if (!feedback) return;

		trackMicroSurveyFeedbackSent(ctx, stepIndex.value + 1, feedback, lastScore());
		advance();
	}

	/** Skips an open question or a choice question that is not required. */
	function skipStep() {
		const step = currentStep.value;
		if ((step?.type !== 'text' && step?.type !== 'choice') || step.required) return;
		advance();
	}

	/**
	 * The user opened the link of a call or link step. The card shows a real link
	 * that opens in a new tab, so the browser handles the navigation, and
	 * Cmd/Ctrl-click and middle-click work. This only records it and moves on.
	 */
	function linkOpened() {
		const ctx = context();
		const step = currentStep.value;
		if (!ctx || (step?.type !== 'call' && step?.type !== 'link')) return;

		trackMicroSurveyLinkClicked(ctx, stepIndex.value + 1, lastScore());
		advance();
	}

	/** Stops micro surveys from the sender of the open survey. Other senders still show. */
	function optOut() {
		const ctx = context();
		const telemetry = telemetryStage();
		const survey = activeSurvey.value;
		if (!ctx || !telemetry || !survey) return;

		trackMicroSurveyOptedOut(ctx, telemetry, stepIndex.value + 1);
		// Test mode saves nothing, so trying the opt-out does not stop real surveys.
		if (!isTestMode()) {
			const history = readHistory();
			writeHistory({
				...history,
				optedOutBy: { ...history.optedOutBy, [survey.sender]: Date.now() },
			});
		}
		finish('opted_out');
	}

	function dismiss() {
		const ctx = context();
		const telemetry = telemetryStage();
		if (ctx && telemetry) trackMicroSurveyDismissed(ctx, telemetry, stepIndex.value + 1, 'closed');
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
		// These two checks only skip work: trigger() finds no survey for these events either.
		// Stryker disable next-line ConditionalExpression: a shortcut, see above.
		if (!posthog.isFeatureEnabled(MICRO_SURVEYS_FLAG)) return;

		const config = parseMicroSurveysConfig(posthog.getFeatureFlagPayload(MICRO_SURVEYS_FLAG));
		// Stryker disable next-line ConditionalExpression,MethodExpression: a shortcut, see above.
		if (!config.surveys.some((survey) => survey.trigger === eventName)) return;

		trigger(eventName, properties);
	});

	// "n8n opened" trigger: once per page load, when the user is signed in and the
	// survey flag has loaded. The server flags arrive after sign-in, so wait for them.
	let openedTriggered = false;
	watch(
		() => Boolean(usersStore.currentUserId) && posthog.isFeatureEnabled(MICRO_SURVEYS_FLAG),
		(ready) => {
			if (!ready || openedTriggered) return;
			openedTriggered = true;
			trigger(N8N_OPENED_TRIGGER);
		},
		{ immediate: true },
	);

	return {
		activeSurvey,
		stage,
		stepIndex,
		currentStep,
		isLastStep,
		isVisible,
		trigger,
		interact,
		respond,
		respondChoice,
		submitText,
		skipStep,
		linkOpened,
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
