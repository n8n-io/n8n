import { createPinia, setActivePinia } from 'pinia';
import { nextTick, reactive } from 'vue';
import { TIME } from '@/app/constants';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { MICRO_SURVEY_THANKS_MS, useMicroSurveysStore } from './microSurveys.store';

const { posthogState, uiState, track, windowOpen, trackListeners } = vi.hoisted(() => ({
	posthogState: { variant: true as unknown, payload: undefined as unknown },
	uiState: { isAnyModalOpen: false, npsOpen: false },
	track: vi.fn(),
	windowOpen: vi.fn(),
	trackListeners: [] as Array<(eventName: string, properties: Record<string, unknown>) => void>,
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
	useUsersStore: vi.fn(() => ({ currentUserId: 'user-1' })),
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
		localStorage.clear();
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
		expect(trackedEventNames()).toEqual(['User shown micro survey']);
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

	it('shows the booking calendar after the call offer', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

		store.respond(2);
		expect(store.stage).toBe('follow_up');

		store.openBooking();
		expect(store.stage).toBe('booking');
		expect(store.bookingUrl).toBe('https://example.com/book');
		expect(windowOpen).not.toHaveBeenCalled();
		expect(trackedEventNames()).toEqual([
			'User shown micro survey',
			'User responded micro survey',
			'User clicked micro survey link',
		]);

		store.backToOffer();
		expect(store.stage).toBe('follow_up');
	});

	it('tracks a Calendly booking made in the embedded calendar', () => {
		posthogState.payload = {
			surveys: [
				{ ...survey, followUp: { ...survey.followUp, url: 'https://calendly.com/acme/20min' } },
			],
		};
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.respond(1);
		store.openBooking();

		window.dispatchEvent(
			new MessageEvent('message', {
				origin: 'https://evil.example',
				data: { event: 'calendly.event_scheduled' },
			}),
		);
		expect(store.booked).toBe(false);

		window.dispatchEvent(
			new MessageEvent('message', {
				origin: 'https://calendly.com',
				data: { event: 'calendly.event_scheduled' },
			}),
		);
		expect(store.booked).toBe(true);
		expect(track).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'User booked micro survey session' }),
			{
				survey_id: 'publish-ease-1',
				trigger: 'workflow_published',
				score: 1,
				provider: 'calendly',
			},
		);

		store.dismiss();
		expect(store.activeSurvey).toBeNull();
		expect(trackedEventNames()).not.toContain('User dismissed micro survey');
	});

	it('opens the booking page in a new tab as a fallback', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);
		store.respond(2);
		store.openBooking();

		store.openBookingInNewTab();

		expect(windowOpen).toHaveBeenCalledWith(
			'https://example.com/book',
			'_blank',
			'noopener,noreferrer',
		);
	});

	it('thanks and closes by itself for a score without follow-up', () => {
		store.trigger('workflow_published');
		vi.advanceTimersByTime(1000);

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
			{ survey_id: 'publish-ease-1', trigger: 'workflow_published', stage: 'question' },
		);
	});
});
