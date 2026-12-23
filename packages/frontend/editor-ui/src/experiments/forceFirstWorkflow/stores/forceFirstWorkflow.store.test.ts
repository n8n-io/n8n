import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { FORCE_FIRST_WORKFLOW_EXPERIMENT } from '@/app/constants/experiments';

import { FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT } from '@/experiments/forceFirstWorkflow/constants';
import {
	forgetDraftId,
	rememberDraftId,
} from '@/experiments/forceFirstWorkflow/workflows/draftWorkflow';

const { track, getVariant, updateUserSettings, getWorkflowsAndFolders } = vi.hoisted(() => ({
	track: vi.fn(),
	getVariant: vi.fn(),
	updateUserSettings: vi.fn(),
	getWorkflowsAndFolders: vi.fn(),
}));

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

const usersStore = reactive({
	currentUserId: 'user-1',
	currentUser: {
		createdAt: daysAgo(1),
		settings: { userActivated: false, dismissedCallouts: {} as Record<string, boolean> },
	} as {
		createdAt?: string;
		settings?: { userActivated?: boolean; dismissedCallouts?: Record<string, boolean> };
	} | null,
	isInstanceOwner: true,
	updateUserSettings,
	isCalloutDismissed: (callout: string) =>
		usersStore.currentUser?.settings?.dismissedCallouts?.[callout] === true,
	setCalloutDismissed: vi.fn((callout: string) => {
		const settings = usersStore.currentUser?.settings;
		if (settings) settings.dismissedCallouts = { ...settings.dismissedCallouts, [callout]: true };
	}),
});
const settingsStore = reactive({ isCloudDeployment: true });

vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('@/app/stores/posthog.store', () => ({ usePostHog: () => ({ getVariant }) }));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => usersStore }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settingsStore }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('@/app/api/workflows', () => ({ getWorkflowsAndFolders }));

import { useForceFirstWorkflowStore } from './forceFirstWorkflow.store';

const featureFlagProperty = `$feature/${FORCE_FIRST_WORKFLOW_EXPERIMENT.name}`;

describe('forceFirstWorkflow store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		track.mockClear();
		getVariant.mockReset();
		updateUserSettings.mockReset();
		getWorkflowsAndFolders.mockReset().mockResolvedValue({ data: [], count: 0 });
		forgetDraftId('user-1');
		usersStore.setCalloutDismissed.mockClear();
		usersStore.currentUser = {
			createdAt: daysAgo(1),
			settings: { userActivated: false, dismissedCallouts: {} },
		};
		usersStore.isInstanceOwner = true;
		settingsStore.isCloudDeployment = true;
	});

	describe('enrollment and eligibility', () => {
		it('forces the flow for an eligible treatment user', async () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);

			const store = useForceFirstWorkflowStore();
			await store.loadEligibility();

			expect(store.isVariantEnabled).toBe(true);
			expect(store.isEligible).toBe(true);
			expect(store.shouldForceFlow).toBe(true);
		});

		it.each([
			{ variant: FORCE_FIRST_WORKFLOW_EXPERIMENT.control, name: 'control' },
			{ variant: undefined, name: 'a user outside the experiment' },
		])('does not force the flow for $name', async ({ variant }) => {
			getVariant.mockReturnValue(variant);
			const store = useForceFirstWorkflowStore();
			await store.loadEligibility();

			expect(store.shouldForceFlow).toBe(false);
		});

		it.each([
			{
				name: 'self-hosted',
				setup: () => (settingsStore.isCloudDeployment = false),
			},
			{ name: 'not an owner', setup: () => (usersStore.isInstanceOwner = false) },
			{
				name: 'an old account',
				setup: () => {
					usersStore.currentUser = { createdAt: daysAgo(30), settings: {} };
				},
			},
			{
				name: 'an activated user',
				setup: () => {
					usersStore.currentUser = {
						createdAt: daysAgo(1),
						settings: { userActivated: true, dismissedCallouts: {} },
					};
				},
			},
			{
				name: 'a user who already finished',
				setup: () => {
					usersStore.currentUser = {
						createdAt: daysAgo(1),
						settings: { dismissedCallouts: { [FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT]: true } },
					};
				},
			},
			{ name: 'no signed-in user', setup: () => (usersStore.currentUser = null) },
		])('is not eligible for $name, even in the treatment', async ({ setup }) => {
			setup();
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);

			const store = useForceFirstWorkflowStore();
			await store.loadEligibility();

			expect(store.isEligible).toBe(false);
			expect(store.shouldForceFlow).toBe(false);
			expect(getWorkflowsAndFolders).not.toHaveBeenCalled();
		});

		describe('for a user who may have built something already', () => {
			beforeEach(() => getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant));

			it('is not eligible when the user has a workflow', async () => {
				getWorkflowsAndFolders.mockResolvedValue({ data: [{ id: 'wf-1' }], count: 1 });
				const store = useForceFirstWorkflowStore();

				await store.loadEligibility();

				expect(store.isEligible).toBe(false);
				expect(store.shouldForceFlow).toBe(false);
			});

			it('does not count the draft of the flow, so a reload opens the flow again', async () => {
				rememberDraftId('user-1', 'draft-1');
				getWorkflowsAndFolders.mockResolvedValue({ data: [{ id: 'draft-1' }], count: 1 });
				const store = useForceFirstWorkflowStore();

				await store.loadEligibility();

				expect(store.shouldForceFlow).toBe(true);
			});

			it('counts a workflow next to the draft of the flow', async () => {
				rememberDraftId('user-1', 'draft-1');
				getWorkflowsAndFolders.mockResolvedValue({
					data: [{ id: 'draft-1' }, { id: 'wf-1' }],
					count: 2,
				});
				const store = useForceFirstWorkflowStore();

				await store.loadEligibility();

				expect(store.shouldForceFlow).toBe(false);
			});

			it('is not eligible before the list is read, or when it cannot be read', async () => {
				getWorkflowsAndFolders.mockRejectedValue(new Error('offline'));
				const store = useForceFirstWorkflowStore();
				expect(store.shouldForceFlow).toBe(false);

				await store.loadEligibility();

				expect(store.shouldForceFlow).toBe(false);
			});

			it('is pending until the first navigation ends, and while the list is read', async () => {
				let answer: (value: { data: never[]; count: number }) => void = () => {};
				getWorkflowsAndFolders.mockReturnValue(
					new Promise((resolve) => {
						answer = resolve;
					}),
				);
				const store = useForceFirstWorkflowStore();
				// Before the guard has run, the decision is open.
				expect(store.isEligibilityPending).toBe(true);

				const loading = store.loadEligibility();
				store.settleEligibility();
				expect(store.isEligibilityPending).toBe(true);
				answer({ data: [], count: 0 });
				await loading;

				expect(store.isEligibilityPending).toBe(false);
				expect(store.shouldForceFlow).toBe(true);
			});

			it('is not pending once the first navigation ended after a failed read', async () => {
				getWorkflowsAndFolders.mockRejectedValue(new Error('offline'));
				const store = useForceFirstWorkflowStore();

				await store.loadEligibility();
				store.settleEligibility();

				expect(store.isEligibilityPending).toBe(false);
			});

			it('is not pending for a user outside the experiment, or an old account', () => {
				getVariant.mockReturnValue(undefined);
				expect(useForceFirstWorkflowStore().isEligibilityPending).toBe(false);

				getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				usersStore.currentUser = { createdAt: daysAgo(30), settings: {} };
				expect(useForceFirstWorkflowStore().isEligibilityPending).toBe(false);
			});

			it('drops the result when the user does not go to the flow, also a late one', async () => {
				let answer: (value: { data: never[]; count: number }) => void = () => {};
				getWorkflowsAndFolders.mockReturnValue(
					new Promise((resolve) => {
						answer = resolve;
					}),
				);
				const store = useForceFirstWorkflowStore();
				const loading = store.loadEligibility();

				store.discardEligibility();
				store.settleEligibility();
				answer({ data: [], count: 0 });
				await loading;

				expect(store.isEligibilityPending).toBe(false);
				expect(store.shouldForceFlow).toBe(false);
			});

			it('makes no request for a user outside the experiment', async () => {
				getVariant.mockReturnValue(undefined);

				await useForceFirstWorkflowStore().loadEligibility();

				expect(getWorkflowsAndFolders).not.toHaveBeenCalled();
			});
		});
	});

	describe('exposure', () => {
		it.each([FORCE_FIRST_WORKFLOW_EXPERIMENT.control, FORCE_FIRST_WORKFLOW_EXPERIMENT.variant])(
			'tracks exposure once for an eligible %s user',
			async (variant) => {
				getVariant.mockReturnValue(variant);
				const store = useForceFirstWorkflowStore();
				await store.loadEligibility();

				store.trackExposure();
				store.trackExposure();

				expect(track).toHaveBeenCalledTimes(1);
				expect(track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_EXPOSED,
					{ variant, [featureFlagProperty]: variant },
				);
			},
		);

		it('does not track exposure for an ineligible user or outside the experiment', () => {
			getVariant.mockReturnValue(undefined);
			useForceFirstWorkflowStore().trackExposure();

			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
			usersStore.isInstanceOwner = false;
			useForceFirstWorkflowStore().trackExposure();

			expect(track).not.toHaveBeenCalled();
		});
	});

	describe('step tracking', () => {
		it('adds the step and the test result to the payload', () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);

			useForceFirstWorkflowStore().trackStepCompleted('test', false);

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_STEP_COMPLETED,
				{
					variant: 'variant',
					[featureFlagProperty]: 'variant',
					step: 'test',
					succeeded: false,
				},
			);
		});

		it('omits the test result for other steps', () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);

			useForceFirstWorkflowStore().trackStepCompleted('email');

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_STEP_COMPLETED,
				{ variant: 'variant', [featureFlagProperty]: 'variant', step: 'email' },
			);
		});
	});

	describe('finishing', () => {
		it('tracks the step and never prompts again after a skip', async () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
			const store = useForceFirstWorkflowStore();

			await store.skip('schedule');

			expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_SKIPPED, {
				variant: 'variant',
				[featureFlagProperty]: 'variant',
				step: 'schedule',
			});
			expect(usersStore.setCalloutDismissed).toHaveBeenCalledWith(
				FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT,
			);
			expect(updateUserSettings).toHaveBeenCalledWith({
				dismissedCallouts: { [FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT]: true },
			});
			expect(store.isFinished).toBe(true);
			expect(store.shouldForceFlow).toBe(false);
		});

		it('tracks the workflow and never prompts again after publishing', async () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
			const store = useForceFirstWorkflowStore();

			await store.complete('wf-1');

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.FORCE_FIRST_WORKFLOW_PUBLISHED,
				{ variant: 'variant', [featureFlagProperty]: 'variant', workflow_id: 'wf-1' },
			);
			expect(store.isFinished).toBe(true);
		});

		it('keeps the local state when saving the settings fails', async () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
			updateUserSettings.mockRejectedValue(new Error('offline'));
			const store = useForceFirstWorkflowStore();

			await expect(store.skip('email')).resolves.toBeUndefined();

			expect(store.isFinished).toBe(true);
		});

		it('stops the flow for a new user who has no settings yet', async () => {
			getVariant.mockReturnValue(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
			usersStore.currentUser = { createdAt: daysAgo(1) };
			// The users store keeps the settings that the server returns.
			updateUserSettings.mockImplementation(async (settings) => {
				if (usersStore.currentUser) usersStore.currentUser.settings = settings;
			});
			const store = useForceFirstWorkflowStore();
			await store.loadEligibility();
			expect(store.shouldForceFlow).toBe(true);

			await store.skip('email');

			expect(store.isFinished).toBe(true);
			expect(store.shouldForceFlow).toBe(false);
			expect(usersStore.currentUser?.settings?.dismissedCallouts).toEqual({
				[FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT]: true,
			});
		});
	});
});
