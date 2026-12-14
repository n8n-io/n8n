import * as cloudPlanStoreModule from '@n8n/stores/cloudPlan.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

import {
	BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT as EXPERIMENT,
	NEW_CLOUD_ONBOARDING_TRACKS as TRACKS,
} from '@/app/constants/experiments';

import {
	LANDED_ON_CANVAS_STORAGE_KEY,
	useBuildManuallyByDefaultStore,
} from './buildManuallyByDefault.store';

const { mockTrack, mockFetchOAuthClientsPreview } = vi.hoisted(() => ({
	mockTrack: vi.fn(),
	mockFetchOAuthClientsPreview: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

vi.mock('@n8n/stores/cloudPlan.store', async () => {
	const { reactive } = await import('vue');
	const create = () =>
		reactive({
			currentUserCloudInfo: null as Record<string, unknown> | null,
			hasCloudPlan: true,
			fetchUserCloudAccount: vi.fn(),
		});
	// Each test gets a new account, so the stores of earlier tests do not react to it.
	let cloudPlan = create();
	return {
		useCloudPlanStore: () => cloudPlan,
		resetCloudPlanStore: () => {
			cloudPlan = create();
		},
	};
});

vi.mock('@n8n/frontend-module-mcp', () => ({
	useMCPStore: () => ({ fetchOAuthClientsPreview: mockFetchOAuthClientsPreview }),
}));

const { resetCloudPlanStore } = cloudPlanStoreModule as typeof cloudPlanStoreModule & {
	resetCloudPlanStore: () => void;
};

let track: string | undefined = TRACKS.buildManually;

/** Saves the arm on the Cloud account, as n8n Cloud does at signup, with the current track. */
function setArm(value: unknown) {
	cloudPlanStoreModule.useCloudPlanStore().currentUserCloudInfo = {
		confirmed: true,
		username: 'user',
		email: 'user@example.com',
		onboardingTrack: track,
		buildManuallyVariant: value as string | undefined,
	};
}

const participationEvent = TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT;

/** The tracked events other than participation, which the store sends on its own. */
function experienceEvents() {
	return mockTrack.mock.calls.filter(([event]) => event !== participationEvent);
}

const composerPayload = {
	variant: EXPERIMENT.canvasComposer,
	[`$feature/${EXPERIMENT.name}`]: EXPERIMENT.canvasComposer,
};

function setMcpAccess(enabled: boolean) {
	useSettingsStore().moduleSettings = {
		mcp: {
			mcpAccessEnabled: enabled,
			mcpManagedByEnv: false,
			autoExposeNewWorkflows: false,
			preferencesEnabled: false,
			skillsEnabled: false,
		},
	};
}

describe('buildManuallyByDefault store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		localStorage.clear();
		vi.clearAllMocks();
		track = TRACKS.buildManually;
		resetCloudPlanStore();
		setMcpAccess(true);
		useUsersStore().currentUserId = 'user-1';
	});

	describe('currentVariant', () => {
		it.each([EXPERIMENT.control, EXPERIMENT.canvas, EXPERIMENT.canvasComposer])(
			'returns the %s arm',
			(variant) => {
				setArm(variant);

				expect(useBuildManuallyByDefaultStore().currentVariant).toBe(variant);
			},
		);

		it.each([undefined, false, true, 'unknown'])('returns no arm for %s', (variant) => {
			setArm(variant);

			expect(useBuildManuallyByDefaultStore().currentVariant).toBeUndefined();
		});

		it('returns no arm before the Cloud account loads', () => {
			expect(useBuildManuallyByDefaultStore().currentVariant).toBeUndefined();
		});
	});

	describe('loadAssignment', () => {
		it('loads the Cloud account when the app has not loaded it', async () => {
			const cloudPlan = cloudPlanStoreModule.useCloudPlanStore();
			vi.mocked(cloudPlan.fetchUserCloudAccount).mockImplementation(async () => {
				setArm(EXPERIMENT.canvas);
			});
			const store = useBuildManuallyByDefaultStore();

			await store.loadAssignment();

			expect(cloudPlan.fetchUserCloudAccount).toHaveBeenCalledTimes(1);
			expect(store.currentVariant).toBe(EXPERIMENT.canvas);
		});

		it('does not load the account again when it is there', async () => {
			setArm(EXPERIMENT.canvas);

			await useBuildManuallyByDefaultStore().loadAssignment();

			expect(cloudPlanStoreModule.useCloudPlanStore().fetchUserCloudAccount).not.toHaveBeenCalled();
		});

		it('does not load an account without a Cloud plan', async () => {
			// The mocked store is a plain reactive object, so the computed is writable here.
			(cloudPlanStoreModule.useCloudPlanStore() as { hasCloudPlan: boolean }).hasCloudPlan = false;

			await useBuildManuallyByDefaultStore().loadAssignment();

			expect(cloudPlanStoreModule.useCloudPlanStore().fetchUserCloudAccount).not.toHaveBeenCalled();
		});

		it('leaves no arm when the account does not load', async () => {
			vi.mocked(cloudPlanStoreModule.useCloudPlanStore().fetchUserCloudAccount).mockRejectedValue(
				new Error('network'),
			);
			const store = useBuildManuallyByDefaultStore();

			await expect(store.loadAssignment()).resolves.toBeUndefined();
			expect(store.currentVariant).toBeUndefined();
		});
	});

	describe('participation', () => {
		it.each([EXPERIMENT.control, EXPERIMENT.canvas, EXPERIMENT.canvasComposer])(
			'tracks participation once with the saved %s arm',
			async (variant) => {
				setArm(variant);
				useBuildManuallyByDefaultStore();
				setArm(variant);
				await nextTick();

				expect(mockTrack).toHaveBeenCalledTimes(1);
				expect(mockTrack).toHaveBeenCalledWith(participationEvent, {
					name: EXPERIMENT.name,
					variant,
				});
			},
		);

		it('tracks participation again for the next user after a logout and login', async () => {
			setArm(EXPERIMENT.canvas);
			useBuildManuallyByDefaultStore();
			await nextTick();

			useUsersStore().currentUserId = 'user-2';
			setArm(EXPERIMENT.canvas);
			await nextTick();

			expect(mockTrack).toHaveBeenCalledTimes(2);
			expect(mockTrack).toHaveBeenLastCalledWith(participationEvent, {
				name: EXPERIMENT.name,
				variant: EXPERIMENT.canvas,
			});
		});

		it('tracks no participation without a signed-in user', async () => {
			useUsersStore().currentUserId = null;
			setArm(EXPERIMENT.canvas);
			useBuildManuallyByDefaultStore();
			await nextTick();

			expect(mockTrack).not.toHaveBeenCalled();
		});

		it('tracks participation when the account loads later', async () => {
			useBuildManuallyByDefaultStore();
			expect(mockTrack).not.toHaveBeenCalled();

			setArm(EXPERIMENT.canvasComposer);
			await nextTick();

			expect(mockTrack).toHaveBeenCalledWith(participationEvent, {
				name: EXPERIMENT.name,
				variant: EXPERIMENT.canvasComposer,
			});
		});
	});

	describe('onboarding track', () => {
		it.each([TRACKS.assistantPrompt, undefined, false])(
			'enrolls nobody on the %s track, even with an arm',
			async (value) => {
				track = value as string | undefined;
				setArm(EXPERIMENT.canvasComposer);
				const store = useBuildManuallyByDefaultStore();

				expect(store.currentVariant).toBeUndefined();
				expect(store.shouldLandOnCanvas).toBe(false);
				store.trackComposerShown();
				store.recordFirstLanding('root');
				await nextTick();
				expect(mockTrack).not.toHaveBeenCalled();
			},
		);
	});

	describe('landing', () => {
		it.each([
			[EXPERIMENT.control, false],
			[EXPERIMENT.canvas, true],
			[EXPERIMENT.canvasComposer, true],
			[undefined, false],
		])('lands on the canvas for %s: %s', (variant, expected) => {
			setArm(variant);

			expect(useBuildManuallyByDefaultStore().shouldLandOnCanvas).toBe(expected);
		});

		it('lands on the canvas only once for each user', async () => {
			setArm(EXPERIMENT.canvas);
			const store = useBuildManuallyByDefaultStore();

			store.recordFirstLanding('root');
			// useStorage writes to localStorage in a watcher.
			await nextTick();

			expect(store.shouldLandOnCanvas).toBe(false);
			expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBe('["user-1"]');

			useUsersStore().currentUserId = 'user-2';
			expect(store.shouldLandOnCanvas).toBe(true);
		});

		it('keeps the landing of other users when it records a new one', async () => {
			setArm(EXPERIMENT.canvas);
			localStorage.setItem(LANDED_ON_CANVAS_STORAGE_KEY, '["user-0"]');
			const store = useBuildManuallyByDefaultStore();

			store.recordFirstLanding('root');
			await nextTick();

			expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBe('["user-0","user-1"]');
		});

		it('treats a malformed stored value as no landing', () => {
			setArm(EXPERIMENT.canvas);
			localStorage.setItem(LANDED_ON_CANVAS_STORAGE_KEY, 'true');

			expect(useBuildManuallyByDefaultStore().shouldLandOnCanvas).toBe(true);
		});

		it.each([
			[EXPERIMENT.control, 'assistant'],
			[EXPERIMENT.canvas, 'canvas'],
			[EXPERIMENT.canvasComposer, 'canvas'],
		] as const)(
			'tracks the first landing of the %s arm with its destination',
			(variant, destination) => {
				setArm(variant);

				useBuildManuallyByDefaultStore().recordFirstLanding('onboarding_link');

				expect(mockTrack).toHaveBeenCalledWith(
					TELEMETRY_EVENT.INSTANCE_AI.FIRST_EDITOR_LANDING_REACHED,
					{
						variant,
						[`$feature/${EXPERIMENT.name}`]: variant,
						entry_point: 'onboarding_link',
						destination,
					},
				);
			},
		);

		it('tracks the first landing only once for each user', async () => {
			setArm(EXPERIMENT.control);
			const store = useBuildManuallyByDefaultStore();

			store.recordFirstLanding('root');
			await nextTick();
			store.recordFirstLanding('root');

			expect(experienceEvents()).toHaveLength(1);
			expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBe('["user-1"]');
		});

		it('tracks no landing without an arm', () => {
			setArm(undefined);

			useBuildManuallyByDefaultStore().recordFirstLanding('root');

			expect(mockTrack).not.toHaveBeenCalled();
			expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBeNull();
		});

		it('does not land on the canvas without a signed-in user', () => {
			setArm(EXPERIMENT.canvas);
			useUsersStore().currentUserId = null;

			expect(useBuildManuallyByDefaultStore().shouldLandOnCanvas).toBe(false);
		});

		it('records the destination the user got when it differs from the arm', () => {
			setArm(EXPERIMENT.canvas);

			useBuildManuallyByDefaultStore().recordFirstLanding('root', 'assistant');

			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.FIRST_EDITOR_LANDING_REACHED,
				expect.objectContaining({ entry_point: 'root', destination: 'assistant' }),
			);
		});
	});

	describe('mayHaveFirstLanding', () => {
		const DAY_MS = 24 * 60 * 60 * 1000;

		function setCurrentUser(createdAt?: string) {
			const usersStore = useUsersStore();
			usersStore.addUsers([{ id: 'user-1', isPending: false }]);
			// The users API type has no creation date. The signed-in user carries one.
			usersStore.usersById['user-1'].createdAt = createdAt;
		}

		it('is true for a user with an arm who has not landed yet', () => {
			setCurrentUser(new Date(Date.now() - 100 * DAY_MS).toISOString());
			setArm(EXPERIMENT.control);

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(true);
		});

		it('is true for a new owner whose arm has not loaded yet', () => {
			setCurrentUser(new Date(Date.now() - DAY_MS).toISOString());

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(true);
		});

		it.each([
			['an account older than 14 days', new Date(Date.now() - 15 * DAY_MS).toISOString()],
			['an account without a creation date', undefined],
			['an invalid creation date', 'not a date'],
		])('is false without an arm for %s', (_, createdAt) => {
			setCurrentUser(createdAt);

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(false);
		});

		it('is false after the user landed', () => {
			setCurrentUser(new Date().toISOString());
			setArm(EXPERIMENT.canvas);
			localStorage.setItem(LANDED_ON_CANVAS_STORAGE_KEY, '["user-1"]');

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(false);
		});

		it('is false without a Cloud plan', () => {
			setCurrentUser(new Date().toISOString());
			(cloudPlanStoreModule.useCloudPlanStore() as { hasCloudPlan: boolean }).hasCloudPlan = false;

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(false);
		});

		it('is false without a signed-in user', () => {
			useUsersStore().currentUserId = null;
			setArm(EXPERIMENT.canvas);

			expect(useBuildManuallyByDefaultStore().mayHaveFirstLanding()).toBe(false);
		});
	});

	describe('MCP connect row', () => {
		beforeEach(() => {
			setArm(EXPERIMENT.canvasComposer);
		});

		it('hides the row until the check answers', () => {
			mockFetchOAuthClientsPreview.mockReturnValue(new Promise(() => {}));
			const store = useBuildManuallyByDefaultStore();

			void store.refreshConnectedMcpClients();

			expect(store.showConnectRow).toBe(false);
		});

		it('hides the row again while a new check runs', async () => {
			mockFetchOAuthClientsPreview.mockResolvedValueOnce([]);
			const store = useBuildManuallyByDefaultStore();
			await store.refreshConnectedMcpClients();
			expect(store.showConnectRow).toBe(true);

			mockFetchOAuthClientsPreview.mockReturnValue(new Promise(() => {}));
			void store.refreshConnectedMcpClients();

			expect(store.showConnectRow).toBe(false);
		});

		it('hides the row when the user has a connected client', async () => {
			mockFetchOAuthClientsPreview.mockResolvedValue([{ id: 'client' }]);
			const store = useBuildManuallyByDefaultStore();

			await store.refreshConnectedMcpClients();

			expect(mockFetchOAuthClientsPreview).toHaveBeenCalledWith(1);
			expect(store.showConnectRow).toBe(false);
		});

		it('shows the row when the user has no connected client', async () => {
			mockFetchOAuthClientsPreview.mockResolvedValue([]);
			const store = useBuildManuallyByDefaultStore();

			await store.refreshConnectedMcpClients();

			expect(store.showConnectRow).toBe(true);
		});

		it('shows the row without a request when MCP access is off', async () => {
			setMcpAccess(false);
			const store = useBuildManuallyByDefaultStore();

			await store.refreshConnectedMcpClients();

			expect(mockFetchOAuthClientsPreview).not.toHaveBeenCalled();
			expect(store.showConnectRow).toBe(true);
		});

		it('shows the row when the check fails', async () => {
			mockFetchOAuthClientsPreview.mockRejectedValue(new Error('network'));
			const store = useBuildManuallyByDefaultStore();

			await store.refreshConnectedMcpClients();

			expect(store.showConnectRow).toBe(true);
		});
	});

	describe('telemetry', () => {
		it('tracks the composer events with the experiment payload', () => {
			setArm(EXPERIMENT.canvasComposer);
			const store = useBuildManuallyByDefaultStore();

			store.trackComposerShown();
			store.trackComposerPromptSent('Send me a daily summary');
			store.trackConnectOptionClicked('claude');

			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_SHOWN,
				composerPayload,
			);
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_PROMPT_SENT,
				{ ...composerPayload, prompt_length: 23 },
			);
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.MCP.EMPTY_CANVAS_CONNECT_OPTION_CLICKED,
				{ ...composerPayload, client: 'claude' },
			);
		});

		it('highlights the Assistant button once after the composer minimizes', () => {
			setArm(EXPERIMENT.canvasComposer);
			const store = useBuildManuallyByDefaultStore();

			store.minimizeComposer();

			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.EMPTY_CANVAS_COMPOSER_MINIMIZED,
				composerPayload,
			);
			expect(store.consumeAssistantButtonHighlight()).toBe(true);
			expect(store.consumeAssistantButtonHighlight()).toBe(false);
			expect(mockTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.CANVAS_ASSISTANT_BUTTON_TIP_SHOWN,
				composerPayload,
			);
		});

		it.each([EXPERIMENT.control, EXPERIMENT.canvas])('tracks nothing for %s', (variant) => {
			setArm(variant);
			const store = useBuildManuallyByDefaultStore();

			store.trackComposerShown();
			store.trackComposerPromptSent('prompt');
			store.minimizeComposer();
			store.trackConnectOptionClicked('other_assistants');

			expect(experienceEvents()).toEqual([]);
			expect(store.consumeAssistantButtonHighlight()).toBe(false);
		});
	});
});
