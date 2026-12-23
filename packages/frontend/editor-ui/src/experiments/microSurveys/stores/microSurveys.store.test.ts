import { createPinia, setActivePinia } from 'pinia';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { nextTick, reactive } from 'vue';
import { TIME } from '@/app/constants';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { sampleBucket } from '@/experiments/microSurveys/microSurveys.config';
import {
	MICRO_SURVEY_IGNORED_MS,
	MICRO_SURVEY_MODAL_WAIT_MS,
	MICRO_SURVEY_THANKS_MS,
	triggerMicroSurvey,
	useMicroSurveysStore,
} from '@/experiments/microSurveys/stores/microSurveys.store';

const {
	posthogState,
	uiState,
	track,
	trackListeners,
	usersState,
	updateUserSettings,
	loginCurrentUser,
} = vi.hoisted(() => ({
	posthogState: {
		variant: true as unknown,
		payload: undefined as unknown,
		flags: {} as Record<string, unknown>,
	},
	uiState: { isAnyModalOpen: false, npsOpen: false },
	track: vi.fn(),
	trackListeners: [] as Array<(eventName: string, properties: Record<string, unknown>) => void>,
	usersState: {
		currentUser: { id: 'user-1', settings: null } as {
			id: string;
			createdAt?: string | undefined;
			role?: string | undefined;
			settings: Record<string, unknown> | null;
		},
	},
	updateUserSettings: vi.fn(
		async (_settings: { microSurveys: { shown: Record<string, number> } }) => {},
	),
	/** The user as saved on the server: the history that other tabs saved. */
	loginCurrentUser: vi.fn(
		async (): Promise<{ id: string; settings: Record<string, unknown> | null } | null> => null,
	),
}));

vi.mock('@n8n/rest-api-client/api/users', () => ({ loginCurrentUser }));

vi.mock('@/app/plugins/telemetry/trackListeners', () => ({
	onTelemetryTrack: vi.fn((listener: (typeof trackListeners)[number]) => {
		trackListeners.push(listener);
		return () => {};
	}),
}));

/** Sends a tracked event to the listener of the store under test. */
function emitTrackedEvent(eventName: string, properties: Record<string, unknown> = {}) {
	trackListeners[trackListeners.length - 1](eventName, properties);
}

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: vi.fn(() => ({
		isFeatureEnabled: (name: string) =>
			(name in reactivePosthog.flags ? reactivePosthog.flags[name] : reactivePosthog.variant) ===
			true,
		getFeatureFlagPayload: () => posthogState.payload,
		waitForFeatureFlags: async () => ({}),
	})),
}));

const reactiveUi = reactive(uiState);
const reactivePosthog = reactive(posthogState);
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: vi.fn(() => ({
		get isAnyModalOpen() {
			return reactiveUi.isAnyModalOpen;
		},
		get modalsById() {
			return { npsSurvey: { open: reactiveUi.npsOpen } };
		},
	})),
}));

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: vi.fn(() => ({
		get currentUserId() {
			return usersState.currentUser?.id;
		},
		get currentUser() {
			return usersState.currentUser;
		},
		updateUserSettings,
	})),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({ track })),
}));

/** A scale, an optional open question for low scores, and a call for low scores. */
const survey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	delayMs: 1000,
	// The test user is a new account. Tests of that rule turn it back on.
	experiencedUsersOnly: false,
	steps: [
		{ type: 'scale', question: 'How easy was it to publish this workflow?' },
		{
			type: 'text',
			question: 'What made it hard?',
			showIf: { step: 1, scores: [1, 2] },
		},
		{ type: 'call', url: 'https://example.com/book', showIf: { step: 1, scores: [1, 2] } },
	],
};

function trackedEventNames() {
	return track.mock.calls.map(([event]) => (typeof event === 'string' ? event : event.name));
}

function lastTracked() {
	const [event, properties] = track.mock.calls[track.mock.calls.length - 1];
	return { name: typeof event === 'string' ? event : event.name, properties };
}

/** Properties of the last call of one event, or undefined when it was not sent. */
function lastTrackedOf(event: { name: string }) {
	const calls = track.mock.calls.filter(
		([sent]) => (typeof sent === 'string' ? sent : sent.name) === event.name,
	);
	return calls.at(-1)?.[1];
}

const EVENTS = TELEMETRY_EVENT.MICRO_SURVEYS;

describe('useMicroSurveysStore', () => {
	let store: ReturnType<typeof useMicroSurveysStore>;

	/** Shows the survey, with its first step open. */
	function openSurvey() {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
	}

	beforeEach(() => {
		vi.useFakeTimers({ now: 1_800_000_000_000 });
		vi.clearAllMocks();
		usersState.currentUser = { id: 'user-1', settings: null };
		// By default, the server has what this tab saved last.
		loginCurrentUser.mockImplementation(async () =>
			usersState.currentUser
				? { id: usersState.currentUser.id, settings: usersState.currentUser.settings }
				: null,
		);
		posthogState.variant = true;
		posthogState.payload = { surveys: [survey] };
		posthogState.flags = {};
		reactiveUi.isAnyModalOpen = false;
		reactiveUi.npsOpen = false;
		setActivePinia(createPinia());
		useSettingsStore().settings.telemetry = { enabled: true };
		useRootStore().setInstanceId('instance-1');
		store = useMicroSurveysStore();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	it('shows the first question straight away, after the delay', () => {
		expect(store.currentStep).toBeNull();
		store.trigger('workflow_published');
		expect(store.activeSurvey).toBeNull();
		expect(store.isVisible).toBe(false);

		vi.advanceTimersByTime(1000);
		expect(store.isVisible).toBe(true);
		expect(store.stage).toBe('step');
		expect(store.currentStep?.type).toBe('scale');
		expect(trackedEventNames()).toEqual([EVENTS.USER_SHOWN_MICRO_SURVEY.name]);
		expect(lastTrackedOf(EVENTS.USER_SHOWN_MICRO_SURVEY)).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
		});
	});

	it('closes a card the user ignores for 60 seconds', () => {
		openSurvey();

		vi.advanceTimersByTime(MICRO_SURVEY_IGNORED_MS);

		expect(store.activeSurvey).toBeNull();
		expect(lastTracked()).toEqual({
			name: EVENTS.USER_DISMISSED_MICRO_SURVEY.name,
			properties: {
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				sender: 'research',
				stage: 'scale',
				step: 1,
				reason: 'timed_out',
			},
		});
	});

	it('keeps the card open once the user touches it', () => {
		openSurvey();

		store.interact();
		vi.advanceTimersByTime(MICRO_SURVEY_IGNORED_MS * 2);

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('does not start while an error message is on screen', () => {
		const toast = document.createElement('div');
		toast.className = 'el-notification right';
		toast.innerHTML = '<i class="el-notification__icon el-notification--error"></i>';
		document.body.appendChild(toast);

		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		toast.remove();
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('does not show when an error message appears during the delay', () => {
		store.trigger('workflow_published');
		const toast = document.createElement('div');
		toast.className = 'el-notification right';
		toast.innerHTML = '<i class="el-notification__icon el-notification--error"></i>';
		document.body.appendChild(toast);

		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey).toBeNull();
		toast.remove();
	});

	it('skips new users unless the survey includes them', () => {
		posthogState.payload = {
			cooldownDays: 0,
			surveys: [{ ...survey, experiencedUsersOnly: true }],
		};
		const tenDaysAgo = new Date(Date.now() - 10 * TIME.DAY).toISOString();
		const fortyDaysAgo = new Date(Date.now() - 40 * TIME.DAY).toISOString();

		// New account, activated: skipped.
		usersState.currentUser = {
			id: 'user-1',
			createdAt: tenDaysAgo,
			settings: { userActivated: true },
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		// Old account, not activated: skipped.
		usersState.currentUser = {
			id: 'user-1',
			createdAt: fortyDaysAgo,
			settings: { userActivated: false },
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		// Old account, activated: shown.
		usersState.currentUser = {
			id: 'user-1',
			createdAt: fortyDaysAgo,
			settings: { userActivated: true },
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('skips the steps whose scores do not match', () => {
		openSurvey();

		store.respond(5);

		expect(store.stage).toBe('thanks');
		vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
		expect(store.activeSurvey).toBeNull();
	});

	it('walks through every matching step in order', () => {
		openSurvey();

		store.respond(2);
		expect(lastTracked().properties).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
			step: 1,
			score: 2,
			start: 1,
			scale: 5,
		});
		expect(store.currentStep?.type).toBe('text');
		expect(store.isLastStep).toBe(false);

		store.submitText('   ');
		expect(store.currentStep?.type).toBe('text');

		store.submitText(`  ${'a'.repeat(700)}  `);
		expect(lastTracked()).toEqual({
			name: EVENTS.USER_SENT_MICRO_SURVEY_FEEDBACK.name,
			properties: {
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				sender: 'research',
				step: 2,
				feedback: 'a'.repeat(500),
				score: 2,
			},
		});
		expect(store.currentStep?.type).toBe('call');
		expect(store.isLastStep).toBe(true);

		store.linkOpened();
		expect(lastTrackedOf(EVENTS.USER_CLICKED_MICRO_SURVEY_LINK)).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
			step: 3,
			score: 2,
		});
		expect(lastTracked()).toEqual({
			name: EVENTS.USER_COMPLETED_MICRO_SURVEY.name,
			properties: {
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				sender: 'research',
				steps_seen: 3,
			},
		});
		expect(store.stage).toBe('thanks');
	});

	it('lets the user skip an open question that is not required', () => {
		openSurvey();
		store.respond(1);

		store.skipStep();

		expect(store.currentStep?.type).toBe('call');
		expect(trackedEventNames()).not.toContain(EVENTS.USER_SENT_MICRO_SURVEY_FEEDBACK.name);
	});

	it('does not skip a required open question', () => {
		posthogState.payload = {
			surveys: [
				{ ...survey, steps: [{ type: 'text', question: 'What did you build?', required: true }] },
			],
		};
		openSurvey();

		store.skipStep();

		expect(store.currentStep?.type).toBe('text');
	});

	it('goes straight from a scale to a call', () => {
		posthogState.payload = {
			surveys: [
				{
					...survey,
					steps: [
						{ type: 'scale', question: 'How easy was it?' },
						{ type: 'call', url: 'https://example.com/book' },
					],
				},
			],
		};
		openSurvey();

		store.respond(4);

		expect(store.currentStep?.type).toBe('call');
	});

	it('asks several scale questions in a row', () => {
		posthogState.payload = {
			surveys: [
				{
					...survey,
					steps: [
						{ type: 'scale', question: 'How easy was it?' },
						{ type: 'scale', question: 'How fast was it?', scale: 6 },
						{ type: 'scale', question: 'How likely are you to do it again?', scale: 10 },
					],
				},
			],
		};
		openSurvey();

		store.respond(3);
		store.respond(6);
		expect(store.currentStep?.type === 'scale' && store.currentStep.scale).toBe(10);
		store.respond(9);

		expect(store.stage).toBe('thanks');
		expect(
			track.mock.calls
				.filter(([event]) => event.name === EVENTS.USER_RESPONDED_MICRO_SURVEY.name)
				.map(([, properties]) => [properties.step, properties.score, properties.scale]),
		).toEqual([
			[1, 3, 5],
			[2, 6, 6],
			[3, 9, 10],
		]);
	});

	it('does nothing when the flag is off', () => {
		posthogState.variant = false;
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('does nothing when the flag returns a variant instead of on', () => {
		posthogState.variant = 'control';
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('does nothing when telemetry is disabled', () => {
		useSettingsStore().settings.telemetry = { enabled: false };
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it.each(['Enterprise', 'Enterprise Reseller', 'Acme Embed Partner License', 'OEM License'])(
		'does not show on the sales-led plan "%s"',
		(planName) => {
			useSettingsStore().settings.license = { ...useSettingsStore().settings.license, planName };
			store.trigger('workflow_published');
			vi.advanceTimersByTime(5000);

			expect(store.activeSurvey).toBeNull();
		},
	);

	it('shows on a Trial plan', () => {
		useSettingsStore().settings.license = {
			...useSettingsStore().settings.license,
			planName: 'Trial',
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows on an Enterprise plan when the survey includes Enterprise', () => {
		posthogState.payload = { surveys: [{ ...survey, includeEnterprise: true }] };
		useSettingsStore().settings.license = {
			...useSettingsStore().settings.license,
			planName: 'Enterprise',
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('ignores triggers without a matching survey', () => {
		store.trigger('agent_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('shows each survey only once and respects the cooldown', () => {
		posthogState.payload = {
			cooldownDays: 7,
			surveys: [survey, { ...survey, id: 'publish-ease-2' }],
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.dismiss();

		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		vi.advanceTimersByTime(8 * TIME.DAY);
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-2');
	});

	it('applies the cooldown per sender', () => {
		const csSurvey = { ...survey, id: 'cs-webinar', sender: 'cs' };
		posthogState.payload = {
			cooldownDays: 7,
			surveys: [survey, { ...survey, id: 'publish-ease-2' }, csSurvey],
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
		store.dismiss();

		// Research is cooling down, so the next research survey waits, but CS can still show.
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('cs-webinar');
		store.dismiss();

		// Now both senders are cooling down.
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();
	});

	it('saves the history in the user settings on the server', async () => {
		store.trigger('workflow_published');
		await vi.advanceTimersByTimeAsync(1000);

		const expected = {
			shown: { 'publish-ease-1': 1_800_000_001_000 },
			lastShownBy: { research: 1_800_000_001_000 },
		};
		expect(usersState.currentUser.settings).toEqual({ microSurveys: expected });
		expect(updateUserSettings.mock.calls[0]?.[0]).toStrictEqual({ microSurveys: expected });
	});

	it('keeps the history inside the server limits, dropping the oldest entries', async () => {
		const shown = Object.fromEntries(
			Array.from({ length: 200 }, (_, index) => [`old-${index}`, index + 1]),
		);
		usersState.currentUser.settings = { microSurveys: { shown } };
		store.trigger('workflow_published');
		await vi.advanceTimersByTimeAsync(1000);

		const saved = updateUserSettings.mock.calls[0]?.[0].microSurveys.shown ?? {};
		expect(Object.keys(saved)).toHaveLength(200);
		expect(saved['publish-ease-1']).toBe(1_800_000_001_000);
		expect(saved).not.toHaveProperty('old-0');
	});

	it('does not save a waiting write after the user signs out', async () => {
		let finishFirstWrite = () => {};
		updateUserSettings.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishFirstWrite = resolve)),
		);
		openSurvey();
		store.optOut();
		await vi.advanceTimersByTimeAsync(0);
		expect(updateUserSettings).toHaveBeenCalledTimes(1);

		usersState.currentUser = { id: 'user-2', settings: null };
		finishFirstWrite();
		await vi.advanceTimersByTimeAsync(0);

		expect(updateUserSettings).toHaveBeenCalledTimes(1);
		// It does not even read the saved history for the next user.
		expect(loginCurrentUser).toHaveBeenCalledTimes(1);
	});

	it('shows a test send only on the listed instances', () => {
		posthogState.payload = { surveys: [{ ...survey, testInstances: ['instance-2'] }] };
		openSurvey();
		expect(store.activeSurvey).toBeNull();

		posthogState.payload = { surveys: [{ ...survey, testInstances: ['instance-1'] }] };
		openSurvey();
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows a test send to new accounts and Enterprise, and never starts the cooldown', async () => {
		useSettingsStore().settings.license = {
			...useSettingsStore().settings.license,
			planName: 'Enterprise',
		};
		posthogState.payload = {
			surveys: [
				{ ...survey, id: 'test-1', testInstances: ['instance-1'], experiencedUsersOnly: true },
				{ ...survey, id: 'real-1', includeEnterprise: true, experiencedUsersOnly: false },
			],
		};

		openSurvey();
		expect(store.activeSurvey?.id).toBe('test-1');
		store.dismiss();
		await vi.advanceTimersByTimeAsync(0);
		expect(usersState.currentUser.settings).toEqual({
			microSurveys: { shown: { 'test-1': 1_800_000_001_000 } },
		});

		// The real survey from the same sender still shows right after the test.
		openSurvey();
		expect(store.activeSurvey?.id).toBe('real-1');
	});

	describe('audience filters', () => {
		let next = 0;
		/** Shows a survey with these filters, and returns whether this user saw it. */
		function shows(filters: Record<string, unknown>) {
			store.reset();
			const id = `audience-${++next}`;
			// No gap between surveys, so each check stands on its own.
			posthogState.payload = { cooldownDays: 0, surveys: [{ ...survey, id, ...filters }] };
			openSurvey();
			return store.activeSurvey?.id === id;
		}

		it('filters by global role', () => {
			usersState.currentUser.role = 'global:member';
			expect(shows({ roles: ['owner', 'admin'] })).toBe(false);
			usersState.currentUser.role = 'global:admin';
			expect(shows({ roles: ['owner', 'admin'] })).toBe(true);
		});

		it('filters by cloud or self-hosted', () => {
			useSettingsStore().settings.deployment = { type: 'cloud' } as never;
			expect(shows({ hosting: 'self-hosted' })).toBe(false);
			expect(shows({ hosting: 'cloud' })).toBe(true);
		});

		it('filters by plan, whatever the case', () => {
			useSettingsStore().settings.license = {
				...useSettingsStore().settings.license,
				planName: 'Pro',
			};
			expect(shows({ plans: ['Starter'] })).toBe(false);
			expect(shows({ plans: ['starter', 'pro'] })).toBe(true);
		});

		it('filters by account age', () => {
			usersState.currentUser.createdAt = new Date(Date.now() - 10 * TIME.DAY).toISOString();
			expect(shows({ minAccountAgeDays: 30 })).toBe(false);
			expect(shows({ maxAccountAgeDays: 7 })).toBe(false);
			expect(shows({ minAccountAgeDays: 7, maxAccountAgeDays: 14 })).toBe(true);
		});

		it('excludes the user from account age filters when the account date is unknown', () => {
			usersState.currentUser.createdAt = undefined;
			expect(shows({ maxAccountAgeDays: 14 })).toBe(false);
		});

		it('filters by activation', () => {
			usersState.currentUser.settings = { userActivated: true };
			expect(shows({ activated: false })).toBe(false);
			expect(shows({ activated: true })).toBe(true);
		});

		it('filters by minimum n8n version', () => {
			useRootStore().setVersionCli('2.3.9');
			expect(shows({ minVersion: '2.4.0' })).toBe(false);
			useRootStore().setVersionCli('2.10.0');
			expect(shows({ minVersion: '2.4.0' })).toBe(true);
		});

		it('shows a survey only to the share of users it picks', () => {
			const bucketOfNext = () => sampleBucket('instance-1#user-1', `audience-${next + 1}`);
			// A share that ends at this user's bucket leaves them out.
			while (bucketOfNext() === 0) next++;
			expect(shows({ samplePercent: bucketOfNext() })).toBe(false);
			// A share one higher picks them.
			expect(shows({ samplePercent: bucketOfNext() + 1 })).toBe(true);
		});

		it('does not apply audience filters to a test send', () => {
			usersState.currentUser.role = 'global:member';
			expect(shows({ roles: ['owner'], testInstances: ['instance-1'] })).toBe(true);
		});

		it('treats any deployment other than cloud as self-hosted', () => {
			useSettingsStore().settings.deployment = { type: 'default' } as never;
			expect(shows({ hosting: 'cloud' })).toBe(false);
			expect(shows({ hosting: 'self-hosted' })).toBe(true);
		});

		it('includes both ends of an account age range', () => {
			// Each check moves the clock, so set the age right before it.
			const ageIs = (ms: number) => {
				usersState.currentUser.createdAt = new Date(Date.now() - ms).toISOString();
			};
			ageIs(7 * TIME.DAY);
			expect(shows({ minAccountAgeDays: 7 })).toBe(true);
			ageIs(7 * TIME.DAY);
			expect(shows({ maxAccountAgeDays: 7 })).toBe(true);
			ageIs(7 * TIME.DAY + 1);
			expect(shows({ maxAccountAgeDays: 7 })).toBe(false);
		});

		it('treats a user without settings as not activated', () => {
			usersState.currentUser.settings = null;
			expect(shows({ activated: true })).toBe(false);
			expect(shows({ activated: false })).toBe(true);
		});
	});

	describe('experienced users', () => {
		const old = () => new Date(Date.now() - 30 * TIME.DAY).toISOString();

		beforeEach(() => {
			posthogState.payload = { surveys: [{ ...survey, experiencedUsersOnly: true }] };
		});

		it('counts an activated account from exactly 30 days old', () => {
			usersState.currentUser = {
				id: 'user-1',
				createdAt: old(),
				settings: { userActivated: true },
			};
			openSurvey();
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
		});

		it('skips an old account that has no settings yet', () => {
			usersState.currentUser = { id: 'user-1', createdAt: old(), settings: null };
			openSurvey();
			expect(store.activeSurvey).toBeNull();
		});
	});

	describe('choice questions', () => {
		const choiceSurvey = {
			...survey,
			id: 'choice-1',
			steps: [
				{
					type: 'choice',
					question: 'What were you building?',
					options: ['An AI agent', 'A report'],
					multiple: true,
					other: true,
				},
				{
					type: 'text',
					question: 'What else?',
					showIf: { step: 1, choices: ['$other'] },
				},
				{
					type: 'call',
					url: 'https://example.com/book',
					showIf: { step: 1, choices: ['An AI agent'] },
				},
			],
		};

		beforeEach(() => {
			// No gap between surveys, so a test can show a second one.
			posthogState.payload = { cooldownDays: 0, surveys: [choiceSurvey] };
		});

		it('sends the picked options in the order of the survey, and "Other" apart', () => {
			openSurvey();
			store.respondChoice(['$other', 'A report']);

			expect(lastTracked()).toEqual({
				name: EVENTS.USER_ANSWERED_MICRO_SURVEY_CHOICE.name,
				properties: {
					survey_id: 'choice-1',
					trigger: 'workflow_published',
					sender: 'research',
					step: 1,
					choices: ['A report'],
					other: true,
					multiple: true,
				},
			});
		});

		it('shows follow-ups only after the options they name', () => {
			openSurvey();
			store.respondChoice(['$other']);
			expect(store.currentStep?.type).toBe('text');
			expect(store.isLastStep).toBe(true);

			store.reset();
			posthogState.payload = { cooldownDays: 0, surveys: [{ ...choiceSurvey, id: 'choice-2' }] };
			openSurvey();
			store.respondChoice(['An AI agent']);
			expect(store.currentStep?.type).toBe('call');
		});

		it('ignores picks that are not options, and several picks on a single choice', () => {
			openSurvey();
			store.respondChoice(['Something else']);
			store.respondChoice([]);
			expect(store.currentStep?.type).toBe('choice');

			store.reset();
			posthogState.payload = {
				cooldownDays: 0,
				surveys: [
					{
						...choiceSurvey,
						id: 'choice-3',
						steps: [{ ...choiceSurvey.steps[0], multiple: false }],
					},
				],
			};
			openSurvey();
			store.respondChoice(['An AI agent', 'A report']);
			expect(store.currentStep?.type).toBe('choice');
		});

		it('says Next, not Send, while a later step can depend on the answer', () => {
			openSurvey();
			expect(store.isLastStep).toBe(false);
		});

		it('ignores a mix of real and made-up picks', () => {
			openSurvey();
			store.respondChoice(['An AI agent', 'Not an option']);
			expect(lastTrackedOf(EVENTS.USER_ANSWERED_MICRO_SURVEY_CHOICE)).toBeUndefined();
			expect(store.stepIndex).toBe(0);
		});

		it('lets the user skip a choice question that is not required', () => {
			openSurvey();
			store.skipStep();
			expect(store.stage).toBe('thanks');
		});
	});

	it('takes scores from 0 on a scale that starts at 0', () => {
		posthogState.payload = {
			surveys: [
				{
					...survey,
					id: 'nps-1',
					steps: [{ type: 'scale', question: 'How likely?', start: 0, scale: 10 }],
				},
			],
		};
		openSurvey();
		store.respond(0);

		expect(lastTrackedOf(EVENTS.USER_RESPONDED_MICRO_SURVEY)).toMatchObject({
			score: 0,
			start: 0,
			scale: 10,
		});
	});

	describe('completed event', () => {
		it('counts only the steps the user saw', () => {
			openSurvey();
			store.respond(5);

			expect(store.stage).toBe('thanks');
			expect(lastTrackedOf(EVENTS.USER_COMPLETED_MICRO_SURVEY)).toMatchObject({ steps_seen: 1 });
		});

		it('counts a skipped question as seen', () => {
			openSurvey();
			store.respond(1);
			store.skipStep();
			store.linkOpened();

			expect(lastTrackedOf(EVENTS.USER_COMPLETED_MICRO_SURVEY)).toMatchObject({ steps_seen: 3 });
		});

		it('is not sent when the user closes the survey or opts out', () => {
			openSurvey();
			store.dismiss();
			openSurveyAgain();
			store.optOut();

			expect(lastTrackedOf(EVENTS.USER_COMPLETED_MICRO_SURVEY)).toBeUndefined();
		});

		/** Shows a second survey right away: no gap between surveys. */
		function openSurveyAgain() {
			posthogState.payload = { cooldownDays: 0, surveys: [{ ...survey, id: 'publish-ease-2' }] };
			openSurvey();
		}
	});

	it('respects an opt-out saved in another browser', () => {
		usersState.currentUser.settings = { microSurveys: { optedOutBy: { research: 1 } } };
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('waits for open modals to close before it shows', async () => {
		reactiveUi.isAnyModalOpen = true;
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		reactiveUi.isAnyModalOpen = false;
		await nextTick();

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('does not show on top of the NPS survey', () => {
		reactiveUi.npsOpen = true;
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey).toBeNull();
	});

	it('stops future surveys from the same sender after the user opts out', () => {
		posthogState.payload = {
			cooldownDays: 0,
			surveys: [
				survey,
				{ ...survey, id: 'publish-ease-2' },
				{ ...survey, id: 'cs-1', sender: 'cs' },
			],
		};
		openSurvey();
		store.respond(1);

		store.optOut();
		expect(store.stage).toBe('opted_out');
		expect(lastTracked()).toEqual({
			name: EVENTS.USER_OPTED_OUT_OF_MICRO_SURVEYS.name,
			properties: {
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				sender: 'research',
				stage: 'text',
				step: 2,
			},
		});

		expect(usersState.currentUser.settings).toEqual({
			microSurveys: expect.objectContaining({ optedOutBy: { research: expect.any(Number) } }),
		});

		// The next research survey is skipped. The CS survey still shows.
		vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('cs-1');
	});

	it('shows a survey only to users who have its audience flag', () => {
		posthogState.payload = { surveys: [{ ...survey, audienceFlag: 'cs_scaled_emea' }] };
		posthogState.flags = { cs_scaled_emea: false };

		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		posthogState.flags = { cs_scaled_emea: true };
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows a survey only between its start and end dates', () => {
		const now = Date.now();
		posthogState.payload = {
			cooldownDays: 0,
			surveys: [
				{ ...survey, id: 'later', startsAt: new Date(now + TIME.DAY).toISOString() },
				{ ...survey, id: 'over', endsAt: new Date(now - TIME.DAY).toISOString() },
				{ ...survey, id: 'now', startsAt: new Date(now - TIME.DAY).toISOString() },
			],
		};

		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey?.id).toBe('now');
	});

	it('shows an announcement with a link, and opens the link in a new tab', () => {
		posthogState.payload = {
			surveys: [
				{
					...survey,
					steps: [
						{
							type: 'link',
							question: 'Join our webinar on Thursday',
							url: 'https://example.com/webinar',
						},
					],
				},
			],
		};
		openSurvey();
		expect(store.currentStep?.type).toBe('link');

		store.linkOpened();

		expect(lastTrackedOf(EVENTS.USER_CLICKED_MICRO_SURVEY_LINK)).toBeDefined();
		expect(lastTrackedOf(EVENTS.USER_COMPLETED_MICRO_SURVEY)).toMatchObject({ steps_seen: 1 });
		expect(store.stage).toBe('thanks');
	});

	it('waits for the survey flag before an "n8n opened" survey, as it loads after sign-in', async () => {
		reactivePosthog.variant = undefined;
		reactivePosthog.payload = { surveys: [{ ...survey, trigger: 'n8n_opened' }] };
		setActivePinia(createPinia());
		useSettingsStore().settings.telemetry = { enabled: true };
		useRootStore().setInstanceId('instance-1');
		store = useMicroSurveysStore();
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		reactivePosthog.variant = true;
		await nextTick();
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows an "n8n opened" survey once the signed-in user opens n8n', async () => {
		posthogState.payload = { surveys: [{ ...survey, trigger: 'n8n_opened' }] };
		setActivePinia(createPinia());
		useSettingsStore().settings.telemetry = { enabled: true };
		useRootStore().setInstanceId('instance-1');
		store = useMicroSurveysStore();

		await vi.waitFor(() => {
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
		});
	});

	it('tracks a dismiss with the step it happened in', () => {
		openSurvey();
		store.respond(1);
		store.skipStep();

		store.dismiss();

		expect(lastTracked().properties).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
			stage: 'call',
			step: 3,
			reason: 'closed',
		});
		expect(store.activeSurvey).toBeNull();
	});

	it('shows a survey whose trigger is a telemetry event name', () => {
		posthogState.payload = { surveys: [{ ...survey, trigger: 'User opened nodes panel' }] };

		emitTrackedEvent('User saved workflow');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		emitTrackedEvent('User opened nodes panel');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows an event survey only when the trigger properties match', () => {
		posthogState.payload = {
			surveys: [
				{ ...survey, trigger: 'User opened nodes panel', triggerProperties: { mode: 'trigger' } },
			],
		};

		emitTrackedEvent('User opened nodes panel', { mode: 'regular' });
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		emitTrackedEvent('User opened nodes panel', { mode: 'trigger', source: 'canvas' });
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('shows a survey every time in test mode, and saves nothing', () => {
		posthogState.payload = { testMode: true, surveys: [survey] };
		usersState.currentUser.settings = { microSurveys: { optedOutBy: { research: 1 } } };

		for (let run = 0; run < 3; run++) {
			store.trigger('workflow_published');
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
			store.dismiss();
		}
		expect(usersState.currentUser.settings).toEqual({
			microSurveys: { optedOutBy: { research: 1 } },
		});
		expect(updateUserSettings).not.toHaveBeenCalled();
	});

	it('saves nothing when the user opts out in test mode', async () => {
		posthogState.payload = { testMode: true, surveys: [survey] };
		openSurvey();
		store.optOut();
		await vi.advanceTimersByTimeAsync(0);

		expect(store.stage).toBe('opted_out');
		expect(usersState.currentUser.settings).toBeNull();
		expect(updateUserSettings).not.toHaveBeenCalled();
	});

	describe('history saved from another tab', () => {
		it('keeps an opt-out and a shown survey that another tab saved', async () => {
			loginCurrentUser.mockResolvedValueOnce({
				id: 'user-1',
				settings: { microSurveys: { shown: { 'other-1': 5 }, optedOutBy: { cs: 7 } } },
			});
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings.mock.calls[0]?.[0]).toStrictEqual({
				microSurveys: {
					shown: { 'other-1': 5, 'publish-ease-1': 1_800_000_001_000 },
					lastShownBy: { research: 1_800_000_001_000 },
					optedOutBy: { cs: 7 },
				},
			});
		});

		it('keeps the later time when both copies have the same entry', async () => {
			loginCurrentUser.mockResolvedValueOnce({
				id: 'user-1',
				settings: {
					microSurveys: {
						shown: { 'publish-ease-1': 1_900_000_000_000 },
						lastShownBy: { research: 5 },
					},
				},
			});
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings.mock.calls[0]?.[0]).toStrictEqual({
				microSurveys: {
					shown: { 'publish-ease-1': 1_900_000_000_000 },
					lastShownBy: { research: 1_800_000_001_000 },
				},
			});
		});

		it('saves the history of this tab when the server has no settings yet', async () => {
			loginCurrentUser.mockResolvedValueOnce({ id: 'user-1', settings: null });
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings.mock.calls[0]?.[0]).toStrictEqual({
				microSurveys: {
					shown: { 'publish-ease-1': 1_800_000_001_000 },
					lastShownBy: { research: 1_800_000_001_000 },
				},
			});
		});

		it('does not save when the server finds no signed-in user', async () => {
			loginCurrentUser.mockResolvedValueOnce(null);
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings).not.toHaveBeenCalled();
		});

		it('does not save when the server has another user', async () => {
			loginCurrentUser.mockResolvedValueOnce({ id: 'user-2', settings: null });
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings).not.toHaveBeenCalled();
		});

		it('does not save when the user signs out while the history loads', async () => {
			loginCurrentUser.mockImplementationOnce(async () => {
				usersState.currentUser = { id: 'user-2', settings: null };
				return { id: 'user-1', settings: null };
			});
			store.trigger('workflow_published');
			await vi.advanceTimersByTimeAsync(1000);

			expect(updateUserSettings).not.toHaveBeenCalled();
		});
	});

	it('ignores test mode outside development builds', () => {
		vi.stubEnv('DEV', false);
		posthogState.payload = { testMode: true, surveys: [survey] };

		openSurvey();
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
		store.dismiss();

		openSurvey();
		expect(store.activeSurvey).toBeNull();
		expect(usersState.currentUser.settings).toMatchObject({
			microSurveys: { shown: { 'publish-ease-1': 1_800_000_001_000 } },
		});
	});

	it('ignores its own micro survey events', () => {
		posthogState.payload = {
			surveys: [{ ...survey, trigger: EVENTS.USER_SHOWN_MICRO_SURVEY.name }],
		};

		emitTrackedEvent(EVENTS.USER_SHOWN_MICRO_SURVEY.name);
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey).toBeNull();
	});

	it('does nothing in canvas-only mode', () => {
		useSettingsStore().settings.canvasOnly = true;
		openSurvey();
		expect(store.activeSurvey).toBeNull();
	});

	it('does nothing without a signed-in user', () => {
		usersState.currentUser = null as never;
		expect(() => openSurvey()).not.toThrow();
		expect(store.activeSurvey).toBeNull();
	});

	it('saves nothing when the user signed out while the survey was open', () => {
		openSurvey();
		usersState.currentUser = null as never;
		expect(() => store.optOut()).not.toThrow();
		expect(lastTrackedOf(EVENTS.USER_OPTED_OUT_OF_MICRO_SURVEYS)).toBeDefined();
	});

	it('does not show a test send to a user who opted out of its sender', () => {
		usersState.currentUser.settings = { microSurveys: { optedOutBy: { research: 1 } } };
		posthogState.payload = { surveys: [{ ...survey, testInstances: ['instance-1'] }] };
		openSurvey();
		expect(store.activeSurvey).toBeNull();
	});

	it('keeps the newest 20 cooldowns and the first 20 opt-outs', async () => {
		const senders = (prefix: string, count: number) =>
			Object.fromEntries(
				Array.from({ length: count }, (_, index) => [`${prefix}-${index}`, index + 1]),
			);
		usersState.currentUser.settings = {
			microSurveys: { shown: {}, lastShownBy: senders('cool', 20), optedOutBy: senders('out', 21) },
		};
		openSurvey();

		const saved = usersState.currentUser.settings?.microSurveys as Record<
			string,
			Record<string, number>
		>;
		expect(Object.keys(saved.lastShownBy)).toHaveLength(20);
		expect(saved.lastShownBy.research).toBe(1_800_000_001_000);
		expect(saved.lastShownBy).not.toHaveProperty('cool-0');
		expect(Object.keys(saved.optedOutBy)).toHaveLength(20);
		expect(saved.optedOutBy).toHaveProperty('out-0');
		expect(saved.optedOutBy).not.toHaveProperty('out-20');
	});

	describe('actions that do not fit the moment', () => {
		function tryEveryAnswer() {
			store.respond(3);
			store.respondChoice(['A report']);
			store.submitText('Hi');
			store.skipStep();
			store.linkOpened();
		}

		it('do nothing when no survey is open', () => {
			expect(() => {
				tryEveryAnswer();
				store.optOut();
				store.dismiss();
				store.interact();
			}).not.toThrow();
			expect(track).not.toHaveBeenCalled();
			expect(usersState.currentUser.settings).toBeNull();
			expect(store.isLastStep).toBe(false);
		});

		it('ignore answers for another type of step', () => {
			openSurvey();
			track.mockClear();
			store.respondChoice(['A report']);
			store.submitText('Hi');
			store.skipStep();
			store.linkOpened();
			expect(track).not.toHaveBeenCalled();
			expect(store.stepIndex).toBe(0);

			store.respond(1);
			expect(store.currentStep?.type).toBe('text');
			track.mockClear();
			store.respond(2);
			store.respondChoice(['A report']);
			store.linkOpened();
			expect(track).not.toHaveBeenCalled();
			expect(store.currentStep?.type).toBe('text');
		});

		it('ignore answers once the thanks message shows, which closes by itself', () => {
			openSurvey();
			store.respond(5);
			expect(store.stage).toBe('thanks');
			track.mockClear();

			tryEveryAnswer();
			store.optOut();
			store.interact();
			expect(track).not.toHaveBeenCalled();
			expect(store.currentStep).toBeNull();
			expect(store.isLastStep).toBe(false);

			vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
			expect(store.activeSurvey).toBeNull();
		});

		it('no longer counts a finished survey as being on its last step', () => {
			posthogState.payload = {
				surveys: [{ ...survey, steps: [{ type: 'scale', question: 'Q?' }] }],
			};
			openSurvey();
			expect(store.isLastStep).toBe(true);
			store.respond(3);
			expect(store.isLastStep).toBe(false);
		});

		it('closing the thanks message sends no dismiss event', () => {
			openSurvey();
			store.respond(5);
			store.dismiss();
			expect(store.activeSurvey).toBeNull();
			expect(lastTrackedOf(EVENTS.USER_DISMISSED_MICRO_SURVEY)).toBeUndefined();
		});
	});

	it.each([0, 6, 2.5])('ignores the score %s on a scale from 1 to 5', (score) => {
		openSurvey();
		track.mockClear();
		store.respond(score);
		expect(track).not.toHaveBeenCalled();
		expect(store.stepIndex).toBe(0);
	});

	it.each([1, 5])('takes the end score %s on a scale from 1 to 5', (score) => {
		openSurvey();
		store.respond(score);
		expect(lastTrackedOf(EVENTS.USER_RESPONDED_MICRO_SURVEY)).toMatchObject({ score });
	});

	it('sends the latest score, never a choice, with later answers', () => {
		posthogState.payload = {
			surveys: [
				{
					...survey,
					steps: [
						{ type: 'scale', question: 'First?' },
						{ type: 'scale', question: 'Second?' },
						{ type: 'choice', question: 'Which?', options: ['A', 'B'] },
						{ type: 'text', question: 'Why?' },
					],
				},
			],
		};
		openSurvey();
		store.respond(2);
		store.respond(4);
		store.respondChoice(['A']);
		expect(lastTrackedOf(EVENTS.USER_ANSWERED_MICRO_SURVEY_CHOICE)).toMatchObject({ score: 4 });
		store.submitText('Because');
		expect(lastTrackedOf(EVENTS.USER_SENT_MICRO_SURVEY_FEEDBACK)).toMatchObject({ score: 4 });
	});

	it('stays open after an answer, until the user stops for 60 seconds', () => {
		openSurvey();
		store.respond(1);
		vi.advanceTimersByTime(MICRO_SURVEY_IGNORED_MS);
		expect(store.currentStep?.type).toBe('text');
	});

	describe('one survey at a time', () => {
		const other = { ...survey, id: 'other-1', trigger: 'User opened nodes panel', sender: 'cs' };

		beforeEach(() => {
			posthogState.payload = { cooldownDays: 0, surveys: [survey, other] };
		});

		it('does not start a second survey while one waits or shows', () => {
			store.trigger('workflow_published');
			store.trigger('User opened nodes panel');
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('publish-ease-1');

			store.trigger('User opened nodes panel');
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
		});

		it.each(['optOut', 'dismiss'] as const)(
			'never lets the timer of a closed survey close the next one (%s)',
			(action) => {
				openSurvey();
				store[action]();
				vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
				store.trigger('User opened nodes panel');
				vi.advanceTimersByTime(1000);
				expect(store.activeSurvey?.id).toBe('other-1');

				// Past the moment the first survey would have closed by itself.
				vi.advanceTimersByTime(MICRO_SURVEY_IGNORED_MS - MICRO_SURVEY_THANKS_MS - 1000 + 1);
				expect(store.activeSurvey?.id).toBe('other-1');
			},
		);

		it('cancels a waiting survey on reset, and can show one again after', () => {
			store.trigger('workflow_published');
			store.reset();
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey).toBeNull();
			expect(track).not.toHaveBeenCalled();

			openSurvey();
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
		});

		it('shows when a dialog closes at the 60-second limit, then lets the next survey show', async () => {
			reactiveUi.isAnyModalOpen = true;
			store.trigger('workflow_published');
			vi.advanceTimersByTime(1000 + MICRO_SURVEY_MODAL_WAIT_MS);
			reactiveUi.isAnyModalOpen = false;
			await nextTick();
			expect(store.activeSurvey?.id).toBe('publish-ease-1');

			store.dismiss();
			store.trigger('User opened nodes panel');
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('other-1');
		});

		it('gives up when a dialog stays open past the 60-second limit', async () => {
			reactiveUi.isAnyModalOpen = true;
			store.trigger('workflow_published');
			vi.advanceTimersByTime(1000 + MICRO_SURVEY_MODAL_WAIT_MS + 1);
			reactiveUi.isAnyModalOpen = false;
			await nextTick();
			expect(store.activeSurvey).toBeNull();
		});
	});

	it('shows an "n8n opened" survey only once per page load', async () => {
		posthogState.payload = {
			cooldownDays: 0,
			surveys: [
				{ ...survey, trigger: 'n8n_opened' },
				{ ...survey, id: 'opened-2', trigger: 'n8n_opened' },
			],
		};
		setActivePinia(createPinia());
		useSettingsStore().settings.telemetry = { enabled: true };
		useRootStore().setInstanceId('instance-1');
		store = useMicroSurveysStore();
		await vi.waitFor(() => {
			vi.advanceTimersByTime(1000);
			expect(store.activeSurvey?.id).toBe('publish-ease-1');
		});
		store.dismiss();

		// The flag reloads, for example after the user signs in again.
		reactivePosthog.variant = false;
		await nextTick();
		reactivePosthog.variant = true;
		await nextTick();
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();
	});

	it('shows a survey through the entry point for product code', () => {
		triggerMicroSurvey('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});
});
