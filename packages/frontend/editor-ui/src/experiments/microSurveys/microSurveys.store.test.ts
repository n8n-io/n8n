import { createPinia, setActivePinia } from 'pinia';
import { nextTick, reactive } from 'vue';
import { TIME } from '@/app/constants';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	MICRO_SURVEY_NUDGE_MS,
	MICRO_SURVEY_THANKS_MS,
	useMicroSurveysStore,
} from './microSurveys.store';

const { posthogState, uiState, track, windowOpen, trackListeners, usersState, updateUserSettings } =
	vi.hoisted(() => ({
		posthogState: { variant: true as unknown, payload: undefined as unknown },
		uiState: { isAnyModalOpen: false, npsOpen: false },
		track: vi.fn(),
		windowOpen: vi.fn(),
		trackListeners: [] as Array<(eventName: string, properties: Record<string, unknown>) => void>,
		usersState: { currentUser: { id: 'user-1', settings: null as Record<string, unknown> | null } },
		updateUserSettings: vi.fn(async () => {}),
	}));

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
		getVariant: () => posthogState.variant,
		getFeatureFlagPayload: () => posthogState.payload,
	})),
}));

const reactiveUi = reactive(uiState);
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
		currentUserId: 'user-1',
		currentUser: usersState.currentUser,
		updateUserSettings,
	})),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({ track })),
}));

const survey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	question: 'How easy was it to publish this workflow?',
	delayMs: 1000,
	followUp: {
		message: 'Want to talk to us?',
		linkLabel: 'Book a session',
		url: 'https://example.com/book',
		scores: [1, 2],
	},
};

function trackedEventNames() {
	return track.mock.calls.map(([event]) => (typeof event === 'string' ? event : event.name));
}

describe('useMicroSurveysStore', () => {
	let store: ReturnType<typeof useMicroSurveysStore>;

	beforeEach(() => {
		vi.useFakeTimers({ now: 1_800_000_000_000 });
		vi.clearAllMocks();
		usersState.currentUser = { id: 'user-1', settings: null };
		window.open = windowOpen;
		posthogState.variant = true;
		posthogState.payload = { surveys: [survey] };
		reactiveUi.isAnyModalOpen = false;
		reactiveUi.npsOpen = false;
		setActivePinia(createPinia());
		useSettingsStore().settings.telemetry = { enabled: true };
		store = useMicroSurveysStore();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('shows the matching survey after its delay', () => {
		store.trigger('workflow_published');
		expect(store.activeSurvey).toBeNull();

		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey?.id).toBe('publish-ease-1');
		expect(store.stage).toBe('nudge');
		expect(trackedEventNames()).toEqual(['User shown micro survey']);
	});

	it('opens the question from the small prompt', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		store.open();

		expect(store.stage).toBe('question');
		expect(trackedEventNames()).toEqual(['User shown micro survey', 'User opened micro survey']);

		vi.advanceTimersByTime(MICRO_SURVEY_NUDGE_MS);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
	});

	it('closes an ignored small prompt by itself', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		vi.advanceTimersByTime(MICRO_SURVEY_NUDGE_MS);

		expect(store.activeSurvey).toBeNull();
		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User dismissed micro survey' }),
			{
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				stage: 'nudge',
				reason: 'timed_out',
			},
		);
	});

	it('sends written feedback from the follow-up screen', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.open();
		store.respond(1);

		store.sendFeedback('   ');
		expect(store.stage).toBe('follow_up');

		store.sendFeedback(`  ${'a'.repeat(1200)}  `);

		expect(store.stage).toBe('booking');
		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User sent micro survey feedback' }),
			{
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				score: 1,
				feedback: 'a'.repeat(1000),
			},
		);
	});

	it('ends with thanks after the feedback when the survey has no booking link', () => {
		posthogState.payload = {
			surveys: [{ ...survey, followUp: { message: 'Want to tell us more?', scores: [1] } }],
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.open();
		store.respond(1);

		store.sendFeedback('Credentials were confusing');
		store.openBooking();

		expect(store.stage).toBe('thanks');
		expect(windowOpen).not.toHaveBeenCalled();
	});

	it('does nothing when the flag is off', () => {
		posthogState.variant = false;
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

	it('offers a call only after the written feedback, then opens it in a new tab', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		store.open();
		store.respond(2);
		expect(store.stage).toBe('follow_up');

		store.openBooking();
		expect(windowOpen).not.toHaveBeenCalled();

		store.sendFeedback('Credentials were confusing');
		expect(store.stage).toBe('booking');

		store.openBooking();

		expect(windowOpen).toHaveBeenCalledWith(
			'https://example.com/book',
			'_blank',
			'noopener,noreferrer',
		);
		expect(store.stage).toBe('thanks');
		expect(trackedEventNames()).toEqual([
			'User shown micro survey',
			'User opened micro survey',
			'User responded micro survey',
			'User sent micro survey feedback',
			'User clicked micro survey link',
		]);

		vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
		expect(store.activeSurvey).toBeNull();
	});

	it('does not show on an Enterprise plan', () => {
		useSettingsStore().settings.license = {
			...useSettingsStore().settings.license,
			planName: 'Enterprise',
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('saves the history in the user settings on the server', async () => {
		store.trigger('workflow_published');
		await vi.advanceTimersByTimeAsync(1000);

		const expected = {
			shown: { 'publish-ease-1': 1_800_000_001_000 },
			lastShownAt: 1_800_000_001_000,
		};
		expect(usersState.currentUser.settings).toEqual({ microSurveys: expected });
		expect(updateUserSettings).toHaveBeenCalledWith({ microSurveys: expected });
	});

	it('respects an opt-out saved in another browser', () => {
		usersState.currentUser.settings = { microSurveys: { optedOutAt: 1 } };
		store.trigger('workflow_published');
		vi.advanceTimersByTime(5000);

		expect(store.activeSurvey).toBeNull();
	});

	it('thanks and closes by itself for a score without follow-up', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		store.open();
		store.respond(5);
		expect(store.stage).toBe('thanks');

		vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
		expect(store.activeSurvey).toBeNull();
	});

	it('stops all future surveys after the user opts out', () => {
		posthogState.payload = {
			cooldownDays: 0,
			surveys: [survey, { ...survey, id: 'publish-ease-2' }],
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.open();

		store.optOut();
		expect(store.stage).toBe('opted_out');
		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User opted out of micro surveys' }),
			{ survey_id: 'publish-ease-1', trigger: 'workflow_published', stage: 'question' },
		);

		vi.advanceTimersByTime(MICRO_SURVEY_THANKS_MS);
		expect(store.activeSurvey).toBeNull();

		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();
	});

	it('allows opting out from the follow-up screen', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.open();
		store.respond(1);

		store.optOut();

		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User opted out of micro surveys' }),
			expect.objectContaining({ stage: 'follow_up' }),
		);
	});

	it('shows a survey whose trigger is a telemetry event name', () => {
		posthogState.payload = { surveys: [{ ...survey, trigger: 'User opened nodes panel' }] };

		emitTrackedEvent('User saved workflow');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey).toBeNull();

		emitTrackedEvent('User opened nodes panel');
		vi.advanceTimersByTime(1000);
		expect(store.activeSurvey?.id).toBe('publish-ease-1');
		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User shown micro survey' }),
			{ survey_id: 'publish-ease-1', trigger: 'User opened nodes panel' },
		);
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

	it('ignores its own micro survey events', () => {
		posthogState.payload = { surveys: [{ ...survey, trigger: 'User shown micro survey' }] };

		emitTrackedEvent('User shown micro survey');
		vi.advanceTimersByTime(1000);

		expect(store.activeSurvey).toBeNull();
	});

	it('tracks a dismiss with the stage it happened in', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.dismiss();

		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User dismissed micro survey' }),
			{
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				stage: 'nudge',
				reason: 'closed',
			},
		);
	});
});
