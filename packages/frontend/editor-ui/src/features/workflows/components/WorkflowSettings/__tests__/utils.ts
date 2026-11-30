import { defineComponent, type PropType } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import type { RenderResult } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import type { FrontendSettings } from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { EventBus } from '@n8n/utils/event-bus';
import { mock } from 'vitest-mock-extended';
import { createTestWorkflow } from '@/__tests__/mocks';
import { getDropdownItems, mockedStore, type MockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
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
 * The modal shell and the switch are stubbed. The shell needs the UI store to open, and the
 * real switch toggles on pointer movement in jsdom.
 */
export const workflowSettingsStubs = {
	Modal: {
		template:
			'<div role="dialog"><slot name="header" /><slot name="content" /><slot name="footer" /></div>',
	},
	N8nSwitch: {
		props: ['modelValue', 'disabled'],
		emits: ['update:modelValue'],
		template:
			'<button type="button" :data-test-id="$attrs[\'data-test-id\']" :aria-checked="!!modelValue" role="switch" :disabled="disabled" @click="$emit(\'update:modelValue\', !modelValue)" />',
	},
};

/**
 * Stubs with a modal shell that reports when the component asks the modal to close.
 */
export function createWorkflowSettingsStubs(onClose: () => void) {
	return {
		...workflowSettingsStubs,
		Modal: defineComponent({
			props: { eventBus: { type: Object as PropType<EventBus>, default: undefined } },
			setup(props) {
				props.eventBus?.on('close', onClose);
			},
			template: workflowSettingsStubs.Modal.template,
		}),
	};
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
		workflowDocumentStore,
		testWorkflow,
	};
}

function getOptionLabel(option: Element): string {
	const headline = option.querySelector('.option-headline');
	return (headline ?? option).textContent?.trim() ?? '';
}

/** Opens the select inside `row` and returns the labels of its options. */
export async function getOptionLabels(row: HTMLElement): Promise<string[]> {
	const options = await getDropdownItems(row);
	return Array.from(options).map(getOptionLabel);
}

/** Opens the select inside `row` and clicks the option with the given label. */
export async function selectOption(row: HTMLElement, label: string): Promise<void> {
	const options = Array.from(await getDropdownItems(row));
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

/** The number input inside a timeout unit field. The test id sits on the field root. */
export function getTimeoutInput(
	rendered: RenderResult,
	field: 'hours' | 'minutes' | 'seconds',
): HTMLInputElement {
	const input = rendered.getByTestId(`workflow-settings-timeout-${field}`).querySelector('input');
	if (!(input instanceof HTMLInputElement)) {
		throw new Error(`Timeout ${field} input not found`);
	}
	return input;
}

/**
 * Replaces one timeout unit and leaves the field. The number input commits the value on blur.
 */
export async function setTimeoutField(
	rendered: RenderResult,
	field: 'hours' | 'minutes' | 'seconds',
	value: string,
): Promise<void> {
	const input = getTimeoutInput(rendered, field);
	await userEvent.clear(input);
	if (value !== '') {
		await userEvent.type(input, value);
	}
	await userEvent.tab();
}
