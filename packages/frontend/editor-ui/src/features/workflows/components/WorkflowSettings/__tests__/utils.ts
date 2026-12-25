import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor, within, type RenderResult } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import type { FrontendSettings } from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mock } from 'vitest-mock-extended';
import { createTestWorkflow } from '@/__tests__/mocks';
import { getDropdownItems, mockedStore, type MockedStore } from '@/__tests__/utils';
import { WORKFLOW_SETTINGS_MODAL_KEY } from '@/app/constants/modals';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import type { IWorkflowDb } from '@/Interface';

export const TEST_WORKFLOW_ID = '1';

/**
 * The switch is stubbed. The real switch toggles on pointer movement in jsdom.
 * The dialog itself is the real `N8nDialog`. It renders its fields only while the
 * settings modal is open. `setupWorkflowSettingsTest` opens that modal.
 */
export const workflowSettingsStubs = {
	N8nSwitch: {
		props: ['modelValue', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<button type="button" :data-test-id="$attrs[\'data-test-id\']" :aria-checked="!!modelValue" role="switch" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)" />',
	},
};

/** True while the workflow settings dialog is open in the UI store. */
export function isWorkflowSettingsModalOpen(uiStore: ReturnType<typeof useUIStore>): boolean {
	return uiStore.modalsById[WORKFLOW_SETTINGS_MODAL_KEY]?.open === true;
}

export type WorkflowSettingsTestOptions = {
	/** Backend modules that are active. No module is active by default. */
	activeModules?: string[];
	/** Scopes of the user on the workflow. */
	scopes?: Scope[];
	/** Extra fields of the workflow in the list store. */
	workflow?: Partial<IWorkflowDb>;
	/** Set to false for a workflow that was never saved. */
	isSaved?: boolean;
};

export type WorkflowSettingsTestContext = {
	pinia: ReturnType<typeof createTestingPinia>;
	workflowsStore: MockedStore<typeof useWorkflowsStore>;
	workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
	settingsStore: MockedStore<typeof useSettingsStore>;
	sourceControlStore: MockedStore<typeof useSourceControlStore>;
	projectsStore: MockedStore<typeof useProjectsStore>;
	rootStore: ReturnType<typeof useRootStore>;
	uiStore: ReturnType<typeof useUIStore>;
	workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;
	testWorkflow: IWorkflowDb;
};

/**
 * Builds the stores for a saved workflow that the user can update. Stores run real code, only
 * the network calls are replaced.
 */
export function setupWorkflowSettingsTest(
	options: WorkflowSettingsTestOptions = {},
): WorkflowSettingsTestContext {
	const {
		activeModules = [],
		scopes = ['workflow:update'],
		workflow = {},
		isSaved = true,
	} = options;

	const pinia = createTestingPinia({ stubActions: false });
	const workflowsStore = mockedStore(useWorkflowsStore);
	const workflowsListStore = mockedStore(useWorkflowsListStore);
	const settingsStore = mockedStore(useSettingsStore);
	const sourceControlStore = mockedStore(useSourceControlStore);
	const projectsStore = mockedStore(useProjectsStore);
	const rootStore = useRootStore();
	const uiStore = useUIStore();
	uiStore.openModal(WORKFLOW_SETTINGS_MODAL_KEY);

	vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);

	workflowsStore.updateWorkflow = vi.fn().mockResolvedValue(undefined);
	workflowsListStore.fetchWorkflow = vi.fn().mockResolvedValue(undefined);
	settingsStore.getTimezones = vi.fn().mockResolvedValue({});

	const workflowDocumentStore = useWorkflowDocumentStore(
		createWorkflowDocumentId(TEST_WORKFLOW_ID),
	);

	settingsStore.settings = mock<FrontendSettings>({
		enterprise: {},
		envFeatureFlags: {},
		activeModules,
		releaseChannel: 'stable',
	});

	workflowsStore.setWorkflowId(TEST_WORKFLOW_ID);
	workflowDocumentStore.setName('Test Workflow');

	const testWorkflow = createTestWorkflow({
		id: TEST_WORKFLOW_ID,
		name: 'Test Workflow',
		active: true,
		scopes,
		...workflow,
	});
	// A workflow counts as saved when the list store knows it.
	workflowsListStore.workflowsById = isSaved ? { [TEST_WORKFLOW_ID]: testWorkflow } : {};
	workflowsListStore.searchWorkflows.mockResolvedValue([]);
	workflowsListStore.getWorkflowById.mockImplementation(() => testWorkflow);

	return {
		pinia,
		workflowsStore,
		workflowsListStore,
		settingsStore,
		sourceControlStore,
		projectsStore,
		rootStore,
		uiStore,
		workflowDocumentStore,
		testWorkflow,
	};
}

const FORM_CONTROL_SELECTOR = 'input, button, [role="combobox"]';

/** The element that takes the `disabled` state: the tagged element or the field inside it. */
export function getFormControl(rendered: RenderResult, testId: string): Element {
	const tagged = rendered.getAllByTestId(testId);
	for (const element of tagged) {
		if (element.matches(FORM_CONTROL_SELECTOR)) return element;
	}
	for (const element of tagged) {
		const inner = element.querySelector(FORM_CONTROL_SELECTOR);
		if (inner) return inner;
	}
	throw new Error(`No form control found for "${testId}"`);
}

function getOptionLabel(option: Element): string {
	const headline = option.querySelector('.option-headline');
	return (headline ?? option).textContent?.trim() ?? '';
}

// A combobox opens its menu on focus, so a click on a focused input does not open it again.
// When the input has focus, use the open menu or open it with the keyboard.
async function openDropdownItems(row: HTMLElement) {
	const combobox = within(row).queryByRole('combobox');
	if (!combobox || document.activeElement !== combobox) {
		return await getDropdownItems(row);
	}

	if (combobox.getAttribute('aria-expanded') !== 'true') {
		await userEvent.keyboard('{ArrowDown}');
	}
	const content = await waitFor(() => {
		const node = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
		expect(node).toBeInTheDocument();
		return node as HTMLElement;
	});
	// The menu is portaled onto the body. Keep it clickable under the dialog lock.
	content.style.pointerEvents = 'auto';
	return content.querySelectorAll('[role="option"]');
}

/** Opens the select inside `row` and returns the labels of its options. */
export async function getOptionLabels(row: HTMLElement): Promise<string[]> {
	const options = await openDropdownItems(row);
	return Array.from(options).map(getOptionLabel);
}

/** Opens the select inside `row` and clicks the option with the given label. */
export async function selectOption(row: HTMLElement, label: string): Promise<void> {
	const options = Array.from(await openDropdownItems(row));
	const option = options.find((candidate) => getOptionLabel(candidate) === label);
	if (!option) {
		throw new Error(
			`Option "${label}" not found. Options: ${options.map(getOptionLabel).join(', ')}`,
		);
	}
	await userEvent.click(option);
}

/** The settings that the last save request sent. */
export function getSavedSettings(
	workflowsStore: WorkflowSettingsTestContext['workflowsStore'],
): Record<string, unknown> {
	const calls = vi.mocked(workflowsStore.updateWorkflow).mock.calls;
	const lastCall = calls[calls.length - 1];
	if (!lastCall) throw new Error('No save request was sent');
	return { ...lastCall[1].settings };
}

/** Clicks Save and waits for the save request to settle. */
export async function saveSettings(rendered: RenderResult): Promise<void> {
	await userEvent.click(rendered.getByRole('button', { name: 'Save' }));
	await flushPromises();
}
