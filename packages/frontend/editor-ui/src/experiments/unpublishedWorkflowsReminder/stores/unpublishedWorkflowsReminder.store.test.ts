// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import {
	wasUnpublishedWorkflowsReminderShownRecently,
	type UnpublishedWorkflowsReminderCandidate,
} from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, reactive } from 'vue';

import { UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT } from '@/app/constants/experiments';
import {
	UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE_STORAGE_KEY,
	UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY,
	UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT,
	UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_STORAGE_KEY,
} from '@/experiments/unpublishedWorkflowsReminder/constants';
import {
	fetchUnpublishedWorkflowsReminderCandidates,
	fetchUnpublishedWorkflowsReminderStatuses,
	markUnpublishedWorkflowsReminderShown,
} from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.api';

import { useUnpublishedWorkflowsReminderStore } from './unpublishedWorkflowsReminder.store';

const mockTrack = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

const flags: Record<string, unknown> = {};
let flagPayload: unknown;
const overrides: Record<string, { value: string; payload?: unknown }> = {};
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		getVariant: (name: string) => flags[name],
		getFeatureFlagPayload: () => flagPayload,
		overrides,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest', pushRef: '' } }),
}));

// Reactive like the real users store, so computed state follows a dismissed callout.
const dismissed = reactive(new Set<string>());
const mockUpdateUserSettings = vi.fn();
// Reactive like the real users store, so the store follows a replaced user or settings.
const users = reactive<{ current: { id: string; createdAt?: string; settings: object } | null }>({
	current: null,
});
vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({
		get currentUser() {
			return users.current;
		},
		isCalloutDismissed: (callout: string) => dismissed.has(callout),
		setCalloutDismissed: (callout: string) => dismissed.add(callout),
		updateUserSettings: mockUpdateUserSettings,
	}),
}));

const cloudPlan = { userIsTrialing: true, trialExpired: false };
vi.mock('@n8n/stores/cloudPlan.store', () => ({ useCloudPlanStore: () => cloudPlan }));

const openModal = vi.fn();
let anyModalOpen = false;
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		openModal,
		get isAnyModalOpen() {
			return anyModalOpen;
		},
	}),
}));

let personalProject: { id: string } | null = { id: 'personal-project' };
vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		get personalProject() {
			return personalProject;
		},
		getPersonalProject: vi.fn(async () => {
			throw new Error('offline');
		}),
	}),
}));

vi.mock('@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.api', () => ({
	fetchUnpublishedWorkflowsReminderCandidates: vi.fn(),
	fetchUnpublishedWorkflowsReminderStatuses: vi.fn(),
	markUnpublishedWorkflowsReminderShown: vi.fn(async () => undefined),
}));

/** The local day `count` days ago, as `YYYY-MM-DD`. */
function daysAgo(count: number): string {
	const date = new Date();
	date.setDate(date.getDate() - count);
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const candidate = (
	id: string,
	status: UnpublishedWorkflowsReminderCandidate['status'],
	updatedAt = '2026-11-20T00:00:00.000Z',
): UnpublishedWorkflowsReminderCandidate => ({
	id,
	name: `Workflow ${id}`,
	status,
	updatedAt,
	testedAt: '2026-11-19T10:00:00.000Z',
});

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function setUp({
	variant,
	createdAt = new Date(Date.now() - 2 * DAY_MS).toISOString(),
	candidates = [candidate('ok', 'ready'), candidate('bad', 'failed')],
	lastActiveMinutesAgo = 45,
	lastShownDay,
}: {
	variant?: string;
	createdAt?: string;
	candidates?: UnpublishedWorkflowsReminderCandidate[];
	/** `null` for a browser without stored activity. */
	lastActiveMinutesAgo?: number | null;
	/** The day of the last modal, as the server stores it. */
	lastShownDay?: string;
}) {
	flags[UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name] = variant;
	users.current = { id: 'user-1', createdAt, settings: {} };
	// Like the server: a recent modal answers with its day and no workflows.
	const today = new Date().toLocaleDateString('en-CA');
	vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mockResolvedValue(
		lastShownDay && wasUnpublishedWorkflowsReminderShownRecently(lastShownDay, today)
			? { workflows: [], userActivated: false, lastShownDay }
			: { workflows: candidates, userActivated: false },
	);
	if (lastActiveMinutesAgo !== null) {
		localStorage.setItem(
			UNPUBLISHED_WORKFLOWS_REMINDER_LAST_ACTIVE_STORAGE_KEY,
			`user-1:${Date.now() - lastActiveMinutesAgo * MINUTE_MS}`,
		);
	}
	const store = useUnpublishedWorkflowsReminderStore();
	store.noteActivity();
	return store;
}

describe('unpublishedWorkflowsReminder store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		localStorage.clear();
		dismissed.clear();
		personalProject = { id: 'personal-project' };
		anyModalOpen = false;
		cloudPlan.userIsTrialing = true;
		cloudPlan.trialExpired = false;
		flagPayload = undefined;
		for (const key of Object.keys(flags)) delete flags[key];
		for (const key of Object.keys(overrides)) delete overrides[key];
	});

	it.each([
		['is not on a trial', { userIsTrialing: false, trialExpired: false }],
		['has an expired trial', { userIsTrialing: true, trialExpired: true }],
	])('does nothing when the user %s', async (_, plan) => {
		Object.assign(cloudPlan, plan);
		const store = setUp({ variant: UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.variant });

		expect(store.isTracking).toBe(false);
		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(fetchUnpublishedWorkflowsReminderCandidates).not.toHaveBeenCalled();
		expect(mockTrack).not.toHaveBeenCalled();
	});

	it('does nothing when the flag assigns no variant', async () => {
		const store = setUp({ variant: undefined });

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(fetchUnpublishedWorkflowsReminderCandidates).not.toHaveBeenCalled();
		expect(mockTrack).not.toHaveBeenCalled();
	});

	it('waits for a later session than the signup session', async () => {
		const store = setUp({
			variant: 'variant',
			createdAt: new Date(Date.now() - MINUTE_MS).toISOString(),
			lastActiveMinutesAgo: null,
		});

		expect(store.canEvaluate).toBe(false);
		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(fetchUnpublishedWorkflowsReminderCandidates).not.toHaveBeenCalled();
	});

	it('counts a new browser of an account older than 30 minutes', async () => {
		const store = setUp({ variant: 'variant', lastActiveMinutesAgo: null });

		expect(await store.evaluate('workflows_list')).toBe(true);
		expect(mockTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.WORKFLOW.UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED,
			expect.objectContaining({ trigger: 'new_browser', idle_minutes: null }),
		);
	});

	it('adds the activation status from the server to the exposure', async () => {
		const store = setUp({ variant: 'variant' });
		vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mockResolvedValueOnce({
			workflows: [candidate('ok', 'ready')],
			userActivated: true,
		});

		expect(await store.evaluate('workflows_list')).toBe(true);
		expect(mockTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.WORKFLOW.UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED,
			expect.objectContaining({ user_activated: true }),
		);
	});

	it('does not count a new browser while the user saves workflows in another browser', async () => {
		const store = setUp({
			variant: 'variant',
			lastActiveMinutesAgo: null,
			candidates: [candidate('ok', 'ready', new Date(Date.now() - 5 * MINUTE_MS).toISOString())],
		});

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(openModal).not.toHaveBeenCalled();
		expect(mockTrack).not.toHaveBeenCalled();
		expect(store.canEvaluate).toBe(false);
	});

	it('exposes the control arm without a modal and marks the reminder as seen', async () => {
		const store = setUp({ variant: 'control' });

		expect(await store.evaluate('canvas')).toBe(false);

		expect(mockTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.WORKFLOW.UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED,
			{
				surface: 'canvas',
				eligible_count: 2,
				statuses: ['ready', 'failed'],
				trigger: 'idle_return',
				idle_minutes: 45,
				user_activated: false,
				variant: 'control',
				[`$feature/${UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name}`]: 'control',
			},
		);
		expect(openModal).not.toHaveBeenCalled();
		expect(dismissed.has(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT)).toBe(true);
		expect(mockUpdateUserSettings).toHaveBeenCalledWith({
			dismissedCallouts: { [UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT]: true },
		});
	});

	it('opens the modal in the treatment with failed workflows last', async () => {
		const store = setUp({ variant: 'variant' });

		expect(await store.evaluate('workflows_list')).toBe(true);

		expect(openModal).toHaveBeenCalledWith(UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY);
		expect(store.modalWorkflows.map(({ id, position }) => [id, position])).toEqual([
			['ok', 1],
			['bad', 2],
		]);
		expect(store.getShownWorkflow('ok')?.status).toBe('ready');
	});

	it('does not open or expose when the user left the surface during the check', async () => {
		const store = setUp({ variant: 'variant' });

		expect(await store.evaluate('assistant_home', () => false)).toBe(false);

		expect(openModal).not.toHaveBeenCalled();
		expect(mockTrack).not.toHaveBeenCalled();
		expect(dismissed.has(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT)).toBe(false);
	});

	it('does not count a user without eligible workflows as exposed', async () => {
		const store = setUp({ variant: 'variant', candidates: [] });

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(mockTrack).not.toHaveBeenCalled();
		expect(dismissed.has(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT)).toBe(false);
	});

	it('does not repeat a check that found no workflow on the next app load', async () => {
		await setUp({ variant: 'variant', candidates: [] }).evaluate('workflows_list');

		setActivePinia(createPinia());
		expect(await useUnpublishedWorkflowsReminderStore().evaluate('workflows_list')).toBe(false);
		expect(fetchUnpublishedWorkflowsReminderCandidates).toHaveBeenCalledTimes(1);
	});

	it('opens at most once every 3 days, and exposes the user only the first time', async () => {
		const exposures = () =>
			mockTrack.mock.calls.filter(
				([event]) => event === TELEMETRY_EVENT.WORKFLOW.UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED,
			);
		expect(await setUp({ variant: 'variant' }).evaluate('workflows_list')).toBe(true);

		// A later session on the same day, and 2 days after the modal: the server says no.
		setActivePinia(createPinia());
		expect(await setUp({ variant: 'variant', lastShownDay: daysAgo(0) }).evaluate('canvas')).toBe(
			false,
		);
		setActivePinia(createPinia());
		expect(await setUp({ variant: 'variant', lastShownDay: daysAgo(2) }).evaluate('canvas')).toBe(
			false,
		);

		// A later session 3 days after the modal.
		setActivePinia(createPinia());
		expect(await setUp({ variant: 'variant', lastShownDay: daysAgo(3) }).evaluate('canvas')).toBe(
			true,
		);
		expect(openModal).toHaveBeenCalledTimes(2);
		expect(exposures()).toHaveLength(1);
	});

	it('tells the server the local day and the shown workflows, after the seen marker', async () => {
		const store = setUp({ variant: 'variant' });
		await store.evaluate('workflows_list');

		const day = vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mock.calls[0][2];
		expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		await vi.waitFor(() =>
			expect(markUnpublishedWorkflowsReminderShown).toHaveBeenCalledWith(
				expect.anything(),
				'personal-project',
				{ day, workflows: [candidate('ok', 'ready'), candidate('bad', 'failed')] },
			),
		);
		expect(store.getShownWorkflow('ok')?.status).toBe('ready');
	});

	it('does not open when another browser opened the modal recently', async () => {
		const store = setUp({ variant: 'variant' });
		vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mockResolvedValueOnce({
			workflows: [],
			userActivated: false,
			lastShownDay: daysAgo(1),
		});

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(openModal).not.toHaveBeenCalled();
		expect(mockTrack).not.toHaveBeenCalled();
	});

	it('stops the control arm after its exposure, because it never opens the modal', async () => {
		const store = setUp({ variant: 'control' });

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(store.isTracking).toBe(false);
		expect(openModal).not.toHaveBeenCalled();
	});

	it('does not open when another modal opens during the fetch, and tries again later', async () => {
		const store = setUp({ variant: 'variant' });
		vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mockImplementationOnce(async () => {
			anyModalOpen = true;
			return { workflows: [candidate('ok', 'ready')], userActivated: false };
		});

		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(mockTrack).not.toHaveBeenCalled();
		expect(dismissed.has(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT)).toBe(false);

		anyModalOpen = false;
		expect(await store.evaluate('canvas')).toBe(true);
	});

	it('tries again on the next page change when the personal project does not load', async () => {
		const store = setUp({ variant: 'variant' });
		personalProject = null;
		expect(await store.evaluate('workflows_list')).toBe(false);
		expect(fetchUnpublishedWorkflowsReminderCandidates).not.toHaveBeenCalled();

		personalProject = { id: 'personal-project' };
		expect(await store.evaluate('canvas')).toBe(true);
	});

	it('starts one check when the user changes the page during the fetch', async () => {
		const store = setUp({ variant: 'variant' });

		const results = await Promise.all([store.evaluate('workflows_list'), store.evaluate('canvas')]);

		expect(results).toEqual([true, false]);
		expect(fetchUnpublishedWorkflowsReminderCandidates).toHaveBeenCalledTimes(1);
		expect(await store.evaluate('canvas')).toBe(false);
	});

	it('keeps the shown workflows in test mode after the seen marker replaces the settings', async () => {
		overrides[UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name] = {
			value: 'variant',
			payload: { testMode: true },
		};
		// Like the real users store: the server copy replaces the loaded settings.
		mockUpdateUserSettings.mockImplementation(async () => {
			if (users.current) users.current.settings = { dismissedCallouts: {} };
		});
		const store = setUp({ variant: 'variant' });

		expect(await store.evaluate('workflows_list')).toBe(true);

		await vi.waitFor(() => expect(store.getShownWorkflow('ok')?.status).toBe('ready'));
		expect(markUnpublishedWorkflowsReminderShown).not.toHaveBeenCalled();
	});

	it('uses a shorter idle time from a local override payload, but not from PostHog', async () => {
		flagPayload = { idleMinutes: 3 };
		expect(
			await setUp({ variant: 'variant', lastActiveMinutesAgo: 5 }).evaluate('workflows_list'),
		).toBe(false);

		setActivePinia(createPinia());
		overrides[UNPUBLISHED_WORKFLOWS_REMINDER_EXPERIMENT.name] = {
			value: 'variant',
			payload: { idleMinutes: 3 },
		};
		expect(
			await setUp({ variant: 'variant', lastActiveMinutesAgo: 5 }).evaluate('workflows_list'),
		).toBe(true);
	});

	it('ignores a test-mode payload that comes from PostHog', async () => {
		await setUp({ variant: 'variant' }).evaluate('workflows_list');
		flagPayload = { testMode: true };

		setActivePinia(createPinia());
		expect(await setUp({ variant: 'variant', lastShownDay: daysAgo(0) }).evaluate('canvas')).toBe(
			false,
		);
	});

	it('does not expose again or open again in another open tab on the same day', async () => {
		await setUp({ variant: 'variant' }).evaluate('workflows_list');
		await nextTick();
		expect(localStorage.getItem(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_STORAGE_KEY)).toBe('user-1');

		// Another tab: a fresh store, and its settings loaded before the modal. The server
		// knows the day of the modal.
		dismissed.clear();
		setActivePinia(createPinia());
		const otherTab = setUp({ variant: 'variant' });
		vi.mocked(fetchUnpublishedWorkflowsReminderCandidates).mockResolvedValueOnce({
			workflows: [],
			userActivated: false,
			lastShownDay: daysAgo(0),
		});
		mockTrack.mockClear();
		expect(await otherTab.evaluate('canvas')).toBe(false);
		expect(mockTrack).not.toHaveBeenCalled();
	});

	it('hides the workflow cards once the trial ends', async () => {
		const store = setUp({ variant: 'variant' });
		await store.evaluate('workflows_list');
		expect(store.getShownWorkflow('ok')).toBeDefined();

		cloudPlan.trialExpired = true;
		setActivePinia(createPinia());
		expect(useUnpublishedWorkflowsReminderStore().getShownWorkflow('ok')).toBeUndefined();
	});

	it('loads the card list from the server when the seen marker is set', async () => {
		const store = setUp({ variant: 'variant' });
		dismissed.add(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT);
		vi.mocked(fetchUnpublishedWorkflowsReminderStatuses).mockResolvedValueOnce({
			workflows: [candidate('bad', 'ready')],
			lastShownDay: '2026-11-28',
		});

		await store.refreshCardStatuses();

		expect(store.getShownWorkflow('bad')?.status).toBe('ready');
		expect(store.getShownWorkflow('ok')).toBeUndefined();
	});

	it('does not load the card list for a user who never saw the modal', async () => {
		const store = setUp({ variant: 'variant' });

		await store.refreshCardStatuses();

		expect(fetchUnpublishedWorkflowsReminderStatuses).not.toHaveBeenCalled();
	});

	it('keeps the list of a modal that opens while the card list loads', async () => {
		const store = setUp({ variant: 'variant' });
		dismissed.add(UNPUBLISHED_WORKFLOWS_REMINDER_SEEN_CALLOUT);
		vi.mocked(fetchUnpublishedWorkflowsReminderStatuses).mockImplementationOnce(async () => {
			await store.evaluate('workflows_list');
			return { workflows: [], lastShownDay: '2026-11-28' };
		});

		await store.refreshCardStatuses();

		expect(store.getShownWorkflow('ok')?.status).toBe('ready');
	});

	it('keeps the card list when the users list replaces the loaded settings', async () => {
		const store = setUp({ variant: 'variant' });
		await store.evaluate('workflows_list');

		// The users list sends only the known settings, and the editor merges it over the user.
		if (users.current) users.current.settings = { dismissedCallouts: {} };

		expect(store.getShownWorkflow('ok')?.status).toBe('ready');
	});

	it('tracks a click with the variant, status, position and destination', async () => {
		const store = setUp({ variant: 'variant' });
		await store.evaluate('workflows_list');
		const [first] = store.modalWorkflows;

		store.trackWorkflowClicked(first, 'modal', 'editor');

		expect(mockTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW,
			expect.objectContaining({
				workflow_id: 'ok',
				status: 'ready',
				source: 'modal',
				position: 1,
				destination: 'editor',
				variant: 'variant',
			}),
		);
	});
});
// EOF Experiment cleanup
