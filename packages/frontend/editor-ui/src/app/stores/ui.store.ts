import { LOCAL_STORAGE_THEME, LOCAL_STORAGE_SIDEBAR_WIDTH } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import { DELETE_USER_MODAL_KEY } from '@/features/settings/users/users.constants';
import {
	CREATE_FOLDER_MODAL_KEY,
	DELETE_FOLDER_MODAL_KEY,
	MOVE_FOLDER_MODAL_KEY,
} from '@/features/core/folders/folders.constants';
import type { WorkflowListEventMap } from '@/features/core/folders/folders.types';
import {
	COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY,
	COMMUNITY_PACKAGE_MANAGE_ACTIONS,
} from '@/features/settings/communityNodes/communityNodes.constants';
import { STORES } from '@n8n/stores';
import type {
	XYPosition,
	Modals,
	NewCredentialsModal,
	ThemeOption,
	ModalState,
	ModalKey,
	AppliedThemeOption,
	TabOptions,
	INodeUi,
} from '@/Interface';
import { defineStore } from 'pinia';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useModalsStore } from '@n8n/stores/modals.store';
import { applyThemeToBody, getThemeOverride, isValidTheme } from './ui.utils';
import { computed, ref, toRef, watch } from 'vue';
import type { CanvasConnectionEndpoints } from '@/features/workflows/canvas/canvas.types';
import { useLocalStorage, useMediaQuery } from '@vueuse/core';
import type { EventBus } from '@n8n/utils/event-bus';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import identity from 'lodash/identity';
import type { IMenuSettingItem, ModuleLicenseFlag } from '@n8n/frontend-module-sdk';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { showsPlaceholderPage } from '@/app/moduleInitializer/placeholderPage';
import { registerShellModalDefinitions } from '@/app/modalDefinitions.manifest';

let savedTheme: ThemeOption = 'system';

try {
	const value = getThemeOverride();
	if (value !== null) {
		savedTheme = value;
		applyThemeToBody(value);
	}
} catch (e) {}

type UiStore = ReturnType<typeof useUIStore>;

// Tests import this store without running `main.ts`, so bind the definitions here too.
// In the app this binds the same objects again, so nothing changes. Not in the test
// setup file: the catalogue imports the `@/app/constants` barrel, which would load
// into every test file and ignore the test files' `vi.mock` calls. Remove this when
// callers stop importing this store.
registerShellModalDefinitions();

export const useUIStore = defineStore(STORES.UI, () => {
	const telemetry = useTelemetry();
	const activeActions = ref<string[]>([]);
	const activeCredentialType = ref<string | null>(null);
	const theme = useLocalStorage<ThemeOption>(LOCAL_STORAGE_THEME, savedTheme, {
		writeDefaults: false,
		serializer: {
			read: (value) => (isValidTheme(value) ? value : savedTheme),
			write: identity,
		},
	});

	/**
	 * Modal state lives in `useModalsStore` from `@n8n/stores`. The members below
	 * forward to it, so callers of this store keep working while they move over.
	 * `modalStateById` stays a state ref of this store, so tests can still hydrate
	 * and assign it under the `ui` id.
	 */
	const modalsStore = useModalsStore();
	const modalStateById = toRef(modalsStore, 'modalStateById');
	const sidebarMenuCollapsed = useLocalStorage<boolean | null>('sidebar.collapsed', null, {
		serializer: {
			read: (v) => (v === 'null' ? null : v === 'true'),
			write: (v) => String(v),
		},
	});
	const sidebarWidth = useLocalStorage(LOCAL_STORAGE_SIDEBAR_WIDTH, 200);
	/** The navigation rail shows the name of each item under its icon. A choice for this browser. */
	const railLabelsShown = useLocalStorage<boolean>('appNavigation.railLabels', false);
	/** The navigation rail shows its icons at 20px instead of the default size. A choice for this browser. */
	const railLargeIcons = useLocalStorage<boolean>('appNavigation.railLargeIcons', false);
	const currentView = ref<string>('');
	const stateIsDirty = ref<boolean>(false);
	// This tracks only structural changes without metadata (name or tags)
	const hasUnsavedWorkflowChanges = ref<boolean>(false);
	const dirtyStateSetCount = ref<number>(0);
	const lastSelectedNode = ref<string | null>(null);
	const nodeViewOffsetPosition = ref<[number, number]>([0, 0]);
	const nodeViewInitialized = ref<boolean>(false);
	const addFirstStepOnLoad = ref<boolean>(false);
	const processingExecutionResults = ref<boolean>(false);
	const isBlankRedirect = ref<boolean>(false);

	/**
	 * Modules can register their ProjectHeader tabs here
	 * Since these tabs are specific to the page they are on,
	 * we add them to separate arrays so pages can pick the right ones
	 * at render time.
	 * Module name is also added to the key so that we can check if the module is active
	 * when tabs are rendered.\
	 * @example
	 * uiStore.registerCustomTabs('overview', 'data-table', [
	 *   {
	 *     label: 'Data table',
	 *     value: 'data-table',
	 *     to: { name: 'data-table' },
	 *   },
	 * ]);
	 */
	const moduleTabs = ref<
		Record<'overview' | 'project' | 'shared', Record<string, Array<TabOptions<string>>>>
	>({
		overview: {},
		project: {},
		shared: {},
	});

	/**
	 * Settings sidebar items registry per module.
	 * Modules can register items, and the navigation panel lists them on settings pages
	 * when the corresponding module is active.
	 */
	const registeredSettingsPages = ref<Record<string, IMenuSettingItem[]>>({});
	// Module id → license flag, for modules with a placeholder page
	const placeholderLicenseFlags = ref<Record<string, ModuleLicenseFlag>>({});

	const appGridDimensions = ref<{ width: number; height: number }>({ width: 0, height: 0 });

	// Last interacted with - Canvas v2 specific
	const lastInteractedWithNodeConnection = ref<CanvasConnectionEndpoints | undefined>();
	const lastInteractedWithNodeHandle = ref<string | null>(null);
	const lastInteractedWithNodeId = ref<string | undefined>();
	const lastCancelledConnectionPosition = ref<XYPosition | undefined>();

	const settingsStore = useSettingsStore();

	const isDarkThemePreferred = useMediaQuery('(prefers-color-scheme: dark)');
	const preferredSystemTheme = computed<AppliedThemeOption>(() =>
		isDarkThemePreferred.value ? 'dark' : 'light',
	);

	const appliedTheme = computed(() => {
		return theme.value === 'system' ? preferredSystemTheme.value : theme.value;
	});

	const contextBasedTranslationKeys = computed(() => {
		const deploymentType = settingsStore.deploymentType;

		let contextKey: '' | '.cloud' = '';
		if (deploymentType === 'cloud') {
			contextKey = '.cloud';
		}

		return {
			feature: {
				unavailable: {
					title: `contextual.feature.unavailable.title${contextKey}`,
				},
			},
			credentials: {
				sharing: {
					unavailable: {
						title: `contextual.credentials.sharing.unavailable.title${contextKey}`,
						description: `contextual.credentials.sharing.unavailable.description${contextKey}`,
						action: `contextual.credentials.sharing.unavailable.action${contextKey}`,
						button: `contextual.credentials.sharing.unavailable.button${contextKey}`,
					},
				},
			},
			workflows: {
				sharing: {
					title: 'contextual.workflows.sharing.title',
					unavailable: {
						title: `contextual.workflows.sharing.unavailable.title${contextKey}`,
						description: {
							modal: `contextual.workflows.sharing.unavailable.description.modal${contextKey}`,
							tooltip: `contextual.workflows.sharing.unavailable.description.tooltip${contextKey}`,
						},
						action: `contextual.workflows.sharing.unavailable.action${contextKey}`,
						button: `contextual.workflows.sharing.unavailable.button${contextKey}`,
					},
				},
			},
			variables: {
				unavailable: {
					title: `contextual.variables.unavailable.title${contextKey}`,
					description: 'contextual.variables.unavailable.description',
					action: `contextual.variables.unavailable.action${contextKey}`,
					button: `contextual.variables.unavailable.button${contextKey}`,
				},
			},
			users: {
				settings: {
					unavailable: {
						title: `contextual.users.settings.unavailable.title${contextKey}`,
						description: `contextual.users.settings.unavailable.description${contextKey}`,
						button: `contextual.users.settings.unavailable.button${contextKey}`,
					},
				},
			},
		} as const;
	});

	const modalsById = computed<Record<string, ModalState>>(() => modalsStore.modalsById);

	const isModalActiveById = computed(() => modalsStore.isModalActiveById);

	const activeModals = computed(() => modalsStore.activeModals);

	const settingsSidebarItems = computed<IMenuSettingItem[]>(() => {
		const items: IMenuSettingItem[] = [];
		Object.entries(registeredSettingsPages.value).forEach(([moduleName, moduleItems]) => {
			if (
				settingsStore.isModuleActive(moduleName) ||
				showsPlaceholderPage(placeholderLicenseFlags.value[moduleName])
			) {
				items.push(...moduleItems.map((item) => ({ available: true, ...item })));
			}
		});
		return items;
	});

	const isReadOnlyView = computed(() => {
		return ![
			VIEWS.WORKFLOW.toString(),
			VIEWS.NEW_WORKFLOW.toString(),
			VIEWS.EXECUTION_DEBUG.toString(),
		].includes(currentView.value);
	});

	const isActionActive = computed(() =>
		activeActions.value.reduce((acc: { [action: string]: boolean }, action) => {
			acc[action] = true;
			return acc;
		}, {}),
	);

	const headerHeight = computed(() => {
		const style = getComputedStyle(document.body);
		return Number(style.getPropertyValue('--header--height'));
	});

	const isAnyModalOpen = computed(() => modalsStore.isAnyModalOpen);

	/**
	 * Whether we are currently in the process of fetching and deserializing
	 * the full execution data and loading it to the store.
	 */
	const isProcessingExecutionResults = computed(() => processingExecutionResults.value);

	// Methods

	const setTheme = (newTheme: ThemeOption): void => {
		theme.value = newTheme;
		applyThemeToBody(newTheme);
	};

	const patchModalState = (name: ModalKey, patch: Partial<ModalState>): void => {
		modalsStore.patchModalState(String(name), patch);
	};

	const setMode = (name: keyof Modals, mode: string): void => {
		patchModalState(name, { mode });
	};

	const setActiveId = (name: keyof Modals, activeId: string | null): void => {
		patchModalState(name, { activeId });
	};

	const setShowAuthSelector = (name: keyof Modals, showAuthSelector: boolean): void => {
		patchModalState(name, { showAuthSelector } as Partial<NewCredentialsModal>);
	};

	const setModalData = (payload: { name: keyof Modals; data: Record<string, unknown> }) => {
		modalsStore.setModalData({ name: String(payload.name), data: payload.data });
	};

	const openModal = (name: ModalKey) => {
		modalsStore.openModal(String(name));
	};

	const openModalWithData = (payload: { name: ModalKey; data: Record<string, unknown> }) => {
		modalsStore.openModalWithData({ name: String(payload.name), data: payload.data });
	};

	const closeModal = (name: ModalKey) => {
		modalsStore.closeModal(String(name));
	};

	const closeAllModals = () => {
		modalsStore.closeAllModals();
	};

	const openDeleteUserModal = (id: string) => {
		setActiveId(DELETE_USER_MODAL_KEY, id);
		openModal(DELETE_USER_MODAL_KEY);
	};

	const openExistingCredential = (
		id: string,
		options: {
			fixedCredentialsOnly?: boolean;
			hideAskAssistant?: boolean;
			appendToBody?: boolean;
			instanceAiCredentialHelp?: NewCredentialsModal['instanceAiCredentialHelp'];
			workflowId?: string;
			contextNode?: INodeUi;
			initialTab?: NewCredentialsModal['initialTab'];
		} = {},
	) => {
		setActiveId(CREDENTIAL_EDIT_MODAL_KEY, id);
		setMode(CREDENTIAL_EDIT_MODAL_KEY, 'edit');
		patchModalState(CREDENTIAL_EDIT_MODAL_KEY, {
			notice: undefined,
			initialName: undefined,
			initialData: undefined,
			destination: undefined,
			createCredential: undefined,
			onInitializeError: undefined,
			projectId: undefined,
			contextNode: options.contextNode,
			closeOnSave: false,
			workflowId: options.workflowId,
			onCredentialCreated: undefined,
			fixedCredentialsOnly: options.fixedCredentialsOnly,
			hideAskAssistant: options.hideAskAssistant,
			appendToBody: options.appendToBody,
			instanceAiCredentialHelp: options.instanceAiCredentialHelp,
			initialTab: options.initialTab,
		} as Partial<NewCredentialsModal>);
		openModal(CREDENTIAL_EDIT_MODAL_KEY);
	};

	const openNewCredential = (
		type: string,
		showAuthOptions = false,
		forceManualMode = false,
		projectId?: string,
		suggestedName?: string,
		nodeName?: string,
		contextNode?: INodeUi,
		options: {
			fixedCredentialsOnly?: boolean;
			hideAskAssistant?: boolean;
			appendToBody?: boolean;
			closeOnSave?: boolean;
			onCredentialCreated?: NewCredentialsModal['onCredentialCreated'];
			instanceAiCredentialHelp?: NewCredentialsModal['instanceAiCredentialHelp'];
			usageScope?: NewCredentialsModal['usageScope'];
			credentialSetupHint?: NewCredentialsModal['credentialSetupHint'];
			notice?: () => string;
			initialName?: NewCredentialsModal['initialName'];
			initialData?: NewCredentialsModal['initialData'];
			destination?: NewCredentialsModal['destination'];
			createCredential?: NewCredentialsModal['createCredential'];
			onInitializeError?: NewCredentialsModal['onInitializeError'];
			workflowId?: string;
		} = {},
	) => {
		setActiveId(CREDENTIAL_EDIT_MODAL_KEY, type);
		setShowAuthSelector(CREDENTIAL_EDIT_MODAL_KEY, showAuthOptions);
		patchModalState(CREDENTIAL_EDIT_MODAL_KEY, {
			forceManualMode,
			closeOnSave: options.closeOnSave ?? false,
			onCredentialCreated: options.onCredentialCreated,
			projectId,
			suggestedName,
			workflowId: options.workflowId,
			nodeName,
			contextNode,
			fixedCredentialsOnly: options.fixedCredentialsOnly,
			hideAskAssistant: options.hideAskAssistant,
			appendToBody: options.appendToBody,
			instanceAiCredentialHelp: options.instanceAiCredentialHelp,
			usageScope: options.usageScope,
			credentialSetupHint: options.credentialSetupHint,
			initialTab: undefined,
			notice: options.notice,
			initialName: options.initialName,
			initialData: options.initialData,
			destination: options.destination,
			createCredential: options.createCredential,
			onInitializeError: options.onInitializeError,
		} as Partial<NewCredentialsModal>);
		setMode(CREDENTIAL_EDIT_MODAL_KEY, 'new');
		openModal(CREDENTIAL_EDIT_MODAL_KEY);
	};

	const openCommunityPackageUninstallConfirmModal = (packageName: string) => {
		setMode(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY, COMMUNITY_PACKAGE_MANAGE_ACTIONS.UNINSTALL);
		setActiveId(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY, packageName);
		openModal(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY);
	};

	const openCommunityPackageUpdateConfirmModal = (packageName: string, source?: string) => {
		telemetry.track('User clicked to open community node update modal', {
			source,
			package_name: packageName,
		});
		setMode(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY, COMMUNITY_PACKAGE_MANAGE_ACTIONS.UPDATE);
		setActiveId(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY, packageName);
		openModal(COMMUNITY_PACKAGE_CONFIRM_MODAL_KEY);
	};

	const openCreateFolderModal = (
		parentName: string,
		onConfirm: (name: string) => Promise<void> | void,
	) => {
		openModalWithData({
			name: CREATE_FOLDER_MODAL_KEY,
			data: { parentName, onConfirm },
		});
	};

	const openDeleteFolderModal = (
		id: string,
		workflowListEventBus: EventBus<WorkflowListEventMap>,
		content: { workflowCount: number; subFolderCount: number },
	) => {
		setActiveId(DELETE_FOLDER_MODAL_KEY, id);
		openModalWithData({ name: DELETE_FOLDER_MODAL_KEY, data: { workflowListEventBus, content } });
	};

	const openMoveToFolderModal = (
		resourceType: 'folder' | 'workflow',
		resource: {
			id: string;
			name: string;
			parentFolderId?: string;
			sharedWithProjects?: ProjectSharingData[];
			homeProjectId?: string;
		},
		workflowListEventBus: EventBus<WorkflowListEventMap>,
	) => {
		openModalWithData({
			name: MOVE_FOLDER_MODAL_KEY,
			data: { resourceType, resource, workflowListEventBus },
		});
	};

	const addActiveAction = (action: string) => {
		if (!activeActions.value.includes(action)) {
			activeActions.value.push(action);
		}
	};

	const removeActiveAction = (action: string) => {
		const actionIndex = activeActions.value.indexOf(action);
		if (actionIndex !== -1) {
			activeActions.value.splice(actionIndex, 1);
		}
	};

	const toggleSidebarMenuCollapse = () => {
		sidebarMenuCollapsed.value = !sidebarMenuCollapsed.value;
		telemetry.track('User toggled sidebar', {
			expanded: !sidebarMenuCollapsed.value,
		});
	};

	function resetLastInteractedWith() {
		lastInteractedWithNodeConnection.value = undefined;
		lastInteractedWithNodeHandle.value = null;
		lastInteractedWithNodeId.value = undefined;
		lastCancelledConnectionPosition.value = undefined;
	}

	const registerCustomTabs = (
		page: 'overview' | 'project' | 'shared',
		moduleName: string,
		tabs: Array<TabOptions<string>>,
	) => {
		if (!moduleTabs.value[page]) {
			throw new Error(`Invalid page type: ${page}`);
		}
		moduleTabs.value[page][moduleName] = tabs;
	};

	const registerSettingsPages = (
		moduleName: string,
		items: IMenuSettingItem[],
		placeholderLicenseFlag?: ModuleLicenseFlag,
	) => {
		registeredSettingsPages.value[moduleName] = items;
		if (placeholderLicenseFlag) placeholderLicenseFlags.value[moduleName] = placeholderLicenseFlag;
	};

	/**
	 * Set whether we are currently in the process of fetching and deserializing
	 * the full execution data and loading it to the store.
	 */
	const setProcessingExecutionResults = (value: boolean) => {
		processingExecutionResults.value = value;
	};

	const markStateDirty = (type: 'workflow' | 'metadata' = 'workflow') => {
		dirtyStateSetCount.value++;
		stateIsDirty.value = true;
		if (type === 'workflow') {
			hasUnsavedWorkflowChanges.value = true;
		}
	};

	const markStateClean = () => {
		stateIsDirty.value = false;
		hasUnsavedWorkflowChanges.value = false;
	};

	/**
	 * The number of open layers, such as dialogs, that cover the page canvas.
	 * A canvas only handles its shortcuts when no layer covers it.
	 */
	const canvasCoverCount = ref(0);

	/**
	 * Covers the canvases below a new layer. Returns a function that removes
	 * the cover. Calls after the first do nothing.
	 */
	function coverCanvas() {
		canvasCoverCount.value++;
		let isReleased = false;
		return function releaseCanvas() {
			if (isReleased) return;
			isReleased = true;
			canvasCoverCount.value--;
		};
	}

	return {
		appGridDimensions,
		settingsSidebarItems,
		appliedTheme,
		contextBasedTranslationKeys,
		isModalActiveById,
		isReadOnlyView,
		isActionActive,
		activeActions,
		headerHeight,
		dirtyStateSetCount: computed(() => dirtyStateSetCount.value),
		stateIsDirty: computed(() => stateIsDirty.value),
		hasUnsavedWorkflowChanges: computed(() => hasUnsavedWorkflowChanges.value),
		isBlankRedirect,
		activeCredentialType,
		lastSelectedNode,
		lastInteractedWithNodeConnection,
		lastInteractedWithNodeHandle,
		lastInteractedWithNodeId,
		lastCancelledConnectionPosition,
		nodeViewOffsetPosition,
		nodeViewInitialized,
		addFirstStepOnLoad,
		sidebarMenuCollapsed,
		railLabelsShown,
		railLargeIcons,
		sidebarWidth,
		theme: computed(() => theme.value),
		modalsById,
		modalStateById,
		currentView,
		isAnyModalOpen,
		activeModals,
		canvasCoverCount: computed(() => canvasCoverCount.value),
		coverCanvas,
		isProcessingExecutionResults,
		setTheme,
		setModalData,
		openModalWithData,
		openModal,
		closeModal,
		closeAllModals,
		openDeleteUserModal,
		openExistingCredential,
		openNewCredential,
		openCommunityPackageUninstallConfirmModal,
		openCommunityPackageUpdateConfirmModal,
		addActiveAction,
		removeActiveAction,
		toggleSidebarMenuCollapse,
		resetLastInteractedWith,
		setProcessingExecutionResults,
		markStateDirty,
		markStateClean,
		openCreateFolderModal,
		openDeleteFolderModal,
		openMoveToFolderModal,
		moduleTabs,
		registerCustomTabs,
		registerSettingsPages,
	};
});

/**
 * Listen for modals opening and closing.
 *
 * Derived from which modals are open, not from which actions were called: there
 * is more than one way a modal closes — `closeModal`, and its definition being
 * unregistered — and an observer keyed on action names sees only the first. That
 * shape breaks silently, with no type error, every time a close path is added.
 *
 * Returns a stop handle, and is owned by the effect scope it is created in, so a
 * caller inside `effectScope()` disposes it by stopping that scope.
 */
export const listenForModalChanges = (opts: {
	store: UiStore;
	onModalOpened?: (name: keyof Modals) => void;
	onModalClosed?: (name: keyof Modals) => void;
}) => {
	const { store, onModalClosed, onModalOpened } = opts;

	return watch(
		() => store.activeModals,
		(openList, previouslyOpenList) => {
			// Deduplicated: the same key can sit on the stack more than once (two
			// callers opening the credential modal), and that must still read as one
			// modal opening once and closing once.
			const open = new Set(openList);
			const previouslyOpen = new Set(previouslyOpenList);

			for (const name of open) {
				if (!previouslyOpen.has(name)) onModalOpened?.(name);
			}
			for (const name of previouslyOpen) {
				if (!open.has(name)) onModalClosed?.(name);
			}
		},
		{ flush: 'sync' },
	);
};
