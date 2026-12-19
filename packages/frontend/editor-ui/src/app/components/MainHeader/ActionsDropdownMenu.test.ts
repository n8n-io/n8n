import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { ref, shallowRef } from 'vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { useRoute } from 'vue-router';
import ActionsDropdownMenu from '@/app/components/MainHeader/ActionsDropdownMenu.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS } from '@/app/constants/localStorage';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { InstanceAiEditorCapabilityKey } from '@/app/composables/useInstanceAiEditorCapability';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowSettingsCache } from '@/app/composables/useWorkflowsCache';
import { GLOBAL_MEMBER_SCOPES, GLOBAL_OWNER_SCOPES, type Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: vi.fn(),
	useRouter: vi.fn().mockReturnValue({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/app/composables/useWorkflowsCache', async (importOriginal) => ({
	actionTypes: (await importOriginal<typeof import('@/app/composables/useWorkflowsCache')>())
		.actionTypes,
	useWorkflowSettingsCache: vi.fn(),
}));

vi.mock('@/app/composables/useDependencies', () => ({
	useDependencies: () => ({
		getDependencies: () => undefined,
		fetchDependencies: vi.fn(),
		fetchDependencyCounts: vi.fn(),
		hasDependencies: () => false,
	}),
}));

vi.mock('@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger', () => ({
	useMcpJsonNudgeTrigger: () => ({ gate: vi.fn() }),
}));

const instanceAiEnabled = ref(true);
vi.mock('@/app/composables/useEditorContext', () => ({
	useEditorContext: () => ({ instanceAi: instanceAiEnabled }),
}));

const instanceAiReady = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => instanceAiReady,
}));

const trackMock = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

const WORKFLOW_ID = 'test-workflow-id';

let suggestedActionsProps: { open?: boolean } = {};

const N8nSuggestedActionsStub = {
	name: 'N8nSuggestedActions',
	props: ['actions', 'ignoreAllLabel', 'popoverAlignment', 'open', 'title', 'notice'],
	setup(props: { open?: boolean }) {
		suggestedActionsProps = props;
		return {};
	},
	template: '<div data-test-id="n8n-suggested-actions-stub" />',
};

const workflowDocumentStoreRef = shallowRef<ReturnType<typeof useWorkflowDocumentStore> | null>(
	null,
);

const renderComponent = createComponentRenderer(ActionsDropdownMenu, {
	props: {
		workflowPermissions: {},
		isNewWorkflow: false,
		isArchived: false,
		id: WORKFLOW_ID,
		name: 'Test Workflow',
		tags: [],
	},
	global: {
		provide: {
			[WorkflowDocumentStoreKey as symbol]: workflowDocumentStoreRef,
		},
		stubs: {
			N8nSuggestedActions: N8nSuggestedActionsStub,
		},
	},
});

function mockWorkflowSettingsCache() {
	vi.mocked(useWorkflowSettingsCache).mockReturnValue({
		isCacheLoading: ref(false),
		getMergedWorkflowSettings: vi.fn().mockResolvedValue({ suggestedActions: {} }),
		getWorkflowSettings: vi.fn().mockResolvedValue({}),
		ignoreSuggestedAction: vi.fn().mockResolvedValue(undefined),
		ignoreAllSuggestedActionsForAllWorkflows: vi.fn().mockResolvedValue(undefined),
		updateFirstActivatedAt: vi.fn().mockResolvedValue(undefined),
	} as unknown as ReturnType<typeof useWorkflowSettingsCache>);
}

async function settle() {
	await flushPromises();
	// The checklist opens in a zero-delay timeout after the activation watcher runs
	await new Promise((resolve) => setTimeout(resolve, 0));
	await flushPromises();
}

describe('ActionsDropdownMenu', () => {
	describe('Auto-expand groups', () => {
		function renderOn(name: string) {
			setActivePinia(createTestingPinia());
			workflowDocumentStoreRef.value = useWorkflowDocumentStore(
				createWorkflowDocumentId(WORKFLOW_ID),
			);
			vi.mocked(useRoute).mockReturnValue({
				name,
				params: { workflowId: WORKFLOW_ID },
				query: {},
				meta: {},
			} as unknown as ReturnType<typeof useRoute>);
			mockWorkflowSettingsCache();
			return renderComponent();
		}

		afterEach(() => {
			localStorage.removeItem(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS);
			vi.clearAllMocks();
		});

		it('lets viewers toggle and save the preference on the Executions tab', async () => {
			const { getByTestId, getByRole } = renderOn(VIEWS.EXECUTION_PREVIEW);
			await userEvent.click(getByTestId('workflow-menu'));
			const option = getByRole('menuitemcheckbox', { name: 'Auto-expand groups' });
			expect(option).not.toBeChecked();

			await userEvent.click(option);
			expect(option).toBeChecked();
			expect(localStorage.getItem(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS)).toBe('true');

			await userEvent.click(option);
			expect(option).not.toBeChecked();
			expect(localStorage.getItem(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS)).toBe('false');
		});

		it('hides the preference in the editor', async () => {
			const { getByTestId, queryByText } = renderOn(VIEWS.WORKFLOW);
			await userEvent.click(getByTestId('workflow-menu'));
			expect(queryByText('Auto-expand groups')).not.toBeInTheDocument();
		});
	});

	describe('Push to git', () => {
		async function openMenu(scopes: Scope[]) {
			const pinia = createTestingPinia({ stubActions: false });
			useRBACStore(pinia).setGlobalScopes(scopes);
			vi.mocked(useRoute).mockReturnValue({
				name: VIEWS.NEW_WORKFLOW,
				params: {},
				query: {},
				meta: {},
			} as unknown as ReturnType<typeof useRoute>);
			const menu = renderComponent({ pinia, props: { isNewWorkflow: true } });
			await userEvent.click(menu.getByRole('button', { name: 'More actions' }));
			return menu;
		}

		it('hides Push to git for members', async () => {
			const menu = await openMenu(GLOBAL_MEMBER_SCOPES);
			expect(menu.getByRole('menu')).toBeVisible();
			expect(menu.queryByText('Push to git')).not.toBeInTheDocument();
		});

		it('shows Push to git for owners', async () => {
			const menu = await openMenu(GLOBAL_OWNER_SCOPES);
			expect(menu.getByRole('menuitem', { name: 'Push to git' })).toBeVisible();
		});
	});

	describe('Production checklist auto-open', () => {
		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
			workflowDocumentStore.setSettings({ executionOrder: 'v1' });
			workflowDocumentStoreRef.value = workflowDocumentStore;

			// Fresh browser: no "first activated" marker is stored for this workflow
			mockWorkflowSettingsCache();
		});

		afterEach(() => {
			vi.clearAllMocks();
			suggestedActionsProps = {};
		});

		// Mirrors the load of a published workflow: activeVersionId comes with the
		// workflow, and the publication status sync then reports 'published'.
		async function loadPublishedWorkflowOn(routeName: string) {
			vi.mocked(useRoute).mockReturnValue({
				name: routeName,
				params: { workflowId: WORKFLOW_ID },
				query: {},
				meta: {},
			} as unknown as ReturnType<typeof useRoute>);

			const pinia = createTestingPinia();
			const settingsStore = useSettingsStore(pinia);
			vi.spyOn(settingsStore, 'isWorkflowPublicationServiceEnabled', 'get').mockReturnValue(true);

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'idle' });

			renderComponent({ pinia });
			await settle();

			workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'published' });
			await settle();
		}

		it.each([VIEWS.EXECUTION_PREVIEW, VIEWS.EXECUTION_HOME, VIEWS.WORKFLOW_EXECUTIONS])(
			'should not open the production checklist automatically on the %s route',
			async (routeName) => {
				await loadPublishedWorkflowOn(routeName);

				expect(suggestedActionsProps.open).not.toBe(true);
			},
		);

		it('should open the production checklist automatically on the workflow editor route', async () => {
			await loadPublishedWorkflowOn(VIEWS.WORKFLOW);

			expect(suggestedActionsProps.open).toBe(true);
		});
	});

	describe('Review with Assistant', () => {
		const ITEM = 'workflow-menu-item-review-with-assistant';
		const HINT = 'review-with-assistant-hint';

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			workflowDocumentStoreRef.value = useWorkflowDocumentStore(
				createWorkflowDocumentId(WORKFLOW_ID),
			);
			vi.mocked(useRoute).mockReturnValue({
				name: VIEWS.WORKFLOW,
				params: { workflowId: WORKFLOW_ID },
				query: {},
				meta: {},
			} as unknown as ReturnType<typeof useRoute>);
			mockWorkflowSettingsCache();
			instanceAiEnabled.value = true;
			instanceAiReady.value = true;
			localStorage.clear();
			// jsdom has no `scrollIntoView`, which the hint calls when it opens.
			Element.prototype.scrollIntoView = vi.fn();
		});

		afterEach(() => {
			vi.clearAllMocks();
			Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
		});

		// The editor host provides `openWorkflow`; the Assistant's artifact host does not.
		function renderMenu({
			isNewWorkflow = false,
			isArchived = false,
			capability = { openWorkflow: vi.fn() },
		}: { isNewWorkflow?: boolean; isArchived?: boolean; capability?: object } = {}) {
			return renderComponent({
				props: { isNewWorkflow, isArchived },
				global: {
					provide: {
						[WorkflowDocumentStoreKey as symbol]: workflowDocumentStoreRef,
						[InstanceAiEditorCapabilityKey as symbol]: capability,
					},
				},
			});
		}

		it('shows the item and the hint in the editor when the Assistant is available', async () => {
			const { getByTestId, queryByTestId } = renderMenu();
			await settle();

			expect(getByTestId(HINT)).toBeInTheDocument();

			await userEvent.click(getByTestId('workflow-menu'));

			// The hint would cover the open menu.
			expect(queryByTestId(HINT)).not.toBeInTheDocument();
			expect(getByTestId(ITEM)).toBeInTheDocument();
			expect(getByTestId(ITEM)).not.toHaveClass('disabled');
		});

		it.each([
			['the Assistant is unavailable', { enabled: false, ready: true }],
			['the Assistant is not set up', { enabled: true, ready: false }],
			['the editor is inside the Assistant', { enabled: true, ready: true, capability: {} }],
			['the workflow is archived', { enabled: true, ready: true, isArchived: true }],
		])('hides the item and the hint when %s', async (_, { enabled, ready, ...menu }) => {
			instanceAiEnabled.value = enabled;
			instanceAiReady.value = ready;
			const { getByTestId, queryByTestId } = renderMenu(menu);
			await settle();

			expect(queryByTestId(HINT)).not.toBeInTheDocument();

			await userEvent.click(getByTestId('workflow-menu'));

			expect(queryByTestId(ITEM)).not.toBeInTheDocument();
		});

		it('disables the item and hides the hint for an unsaved workflow', async () => {
			const { getByTestId, queryByTestId } = renderMenu({ isNewWorkflow: true });
			await settle();

			expect(queryByTestId(HINT)).not.toBeInTheDocument();

			await userEvent.click(getByTestId('workflow-menu'));

			expect(getByTestId(ITEM)).toHaveClass('disabled');
		});

		it('opens the Assistant with a review request for the workflow', async () => {
			const openWorkflow = vi.fn().mockResolvedValue(undefined);
			const { getByTestId } = renderMenu({ capability: { openWorkflow } });
			await settle();

			await userEvent.click(getByTestId('workflow-menu'));
			await userEvent.click(getByTestId(ITEM));

			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_REVIEW_WITH_ASSISTANT,
				{ source: 'workflow_menu', workflow_id: WORKFLOW_ID },
			);
			expect(openWorkflow).toHaveBeenCalledWith('workflow_menu', {
				message:
					'Review this workflow and list what I could improve, such as the logic, error handling and settings. Do not change anything until I say so.',
				prefillType: 'handoff_workflow_review',
			});
		});

		it('ignores a second click while the Assistant is still opening', async () => {
			let finishOpening = () => {};
			const openWorkflow = vi.fn(
				async () => await new Promise<void>((resolve) => (finishOpening = resolve)),
			);
			const { getByTestId } = renderMenu({ capability: { openWorkflow } });
			await settle();

			const clickItem = async () => {
				await userEvent.click(getByTestId('workflow-menu'));
				await userEvent.click(getByTestId(ITEM));
			};
			await clickItem();
			await clickItem();

			expect(openWorkflow).toHaveBeenCalledTimes(1);

			finishOpening();
			await settle();
			await clickItem();

			expect(openWorkflow).toHaveBeenCalledTimes(2);
		});

		it('stops showing the hint after the user dismisses it', async () => {
			const first = renderMenu();
			await settle();

			await userEvent.click(first.getByTestId(`${HINT}-got-it`));
			await settle();

			expect(first.queryByTestId(HINT)).not.toBeInTheDocument();
			first.unmount();

			const second = renderMenu();
			await settle();

			expect(second.queryByTestId(HINT)).not.toBeInTheDocument();
		});

		it('stops showing the hint after the user clicks the item', async () => {
			const first = renderMenu({
				capability: { openWorkflow: vi.fn().mockResolvedValue(undefined) },
			});
			await settle();

			await userEvent.click(first.getByTestId('workflow-menu'));
			await userEvent.click(first.getByTestId(ITEM));
			await settle();

			expect(first.queryByTestId(HINT)).not.toBeInTheDocument();
			first.unmount();

			const second = renderMenu();
			await settle();

			expect(second.queryByTestId(HINT)).not.toBeInTheDocument();
		});
	});
});
