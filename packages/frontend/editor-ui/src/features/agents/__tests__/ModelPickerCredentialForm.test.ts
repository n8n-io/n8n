import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import ModelPickerCredentialForm from '@/features/agents/components/model-picker/ModelPickerCredentialForm.vue';

const mockForm = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/features/credentials/composables/useCredentialForm', () => ({
	useCredentialForm: () => mockForm.current,
}));
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: vi.fn() }),
}));
const showError = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError }),
}));

function createForm(testPasses: boolean) {
	const testedSuccessfully = ref(false);
	const authError = ref('');
	return {
		credentialName: ref('OpenAI account'),
		credentialData: ref({ apiKey: 'sk-test' }),
		credentialProperties: ref([]),
		credentialType: ref<object | null>({ name: 'openAiApi' }),
		homeProject: ref({ id: 'project-1' }),
		isSaving: ref(false),
		showValidationWarning: ref(false),
		requiredPropertiesFilled: ref(true),
		isCredentialTestable: ref(true),
		testedSuccessfully,
		authError,
		initialize: vi.fn(),
		onDataChange: vi.fn(),
		testCredential: vi.fn(async () => {
			testedSuccessfully.value = testPasses;
			authError.value = testPasses ? '' : 'Invalid API key';
		}),
	};
}

describe('ModelPickerCredentialForm', () => {
	const renderComponent = createComponentRenderer(ModelPickerCredentialForm, {
		props: { provider: 'openai', projectId: 'project-1' },
		global: { stubs: { CredentialInputs: true } },
	});

	let credentialsStore: ReturnType<typeof useCredentialsStore>;

	beforeEach(() => {
		const pinia = createTestingPinia();
		credentialsStore = useCredentialsStore(pinia);
		vi.mocked(credentialsStore.createNewCredential).mockResolvedValue({
			id: 'credential-1',
			name: 'OpenAI account',
			type: 'openAiApi',
		} as never);
	});

	async function save(
		testPasses: boolean,
		options: { busy?: boolean; change?: (form: ReturnType<typeof createForm>) => void } = {},
	) {
		const mocked = createForm(testPasses);
		options.change?.(mocked);
		mockForm.current = mocked;
		const rendered = renderComponent({ props: { busy: options.busy } });
		// Enter in a field submits the form, like the Save button of the picker.
		const form = rendered.container.querySelector('form');
		if (!form) throw new Error('The form did not render');
		await fireEvent.submit(form);
		await flushPromises();
		return rendered;
	}

	it('should keep the credential and emit it when its test passes', async () => {
		const { emitted } = await save(true);

		expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();
		expect(credentialsStore.upsertCredential).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'credential-1' }),
		);
		expect(emitted('created')).toEqual([[expect.objectContaining({ id: 'credential-1' })]]);
	});

	it('should delete the credential and show the error when its test fails', async () => {
		const { emitted, getByText } = await save(false);

		expect(credentialsStore.deleteCredential).toHaveBeenCalledWith({ id: 'credential-1' });
		expect(credentialsStore.upsertCredential).not.toHaveBeenCalled();
		expect(emitted('created')).toBeUndefined();
		expect(getByText('Invalid API key')).toBeInTheDocument();
	});

	it('should keep the error when the credential that failed its test cannot be deleted', async () => {
		vi.mocked(credentialsStore.deleteCredential).mockRejectedValueOnce(new Error('Network error'));
		const { emitted } = await save(false);

		expect(showError).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'Network error' }),
			'The credential failed its test, and n8n could not delete it. Delete it on the Credentials page.',
		);
		expect(emitted('created')).toBeUndefined();
	});

	it('should not create a credential while the picker is still finishing one', async () => {
		await save(true, { busy: true });
		expect(credentialsStore.createNewCredential).not.toHaveBeenCalled();
	});

	it('should not create an empty credential when its type did not load', async () => {
		const { getByText } = await save(true, {
			change: (form) => (form.credentialType.value = null),
		});

		expect(credentialsStore.createNewCredential).not.toHaveBeenCalled();
		expect(
			getByText('The credential form did not load. Reload the page and try again.'),
		).toBeInTheDocument();
	});

	it('should load project options and move focus into the form', async () => {
		const { container } = await save(true, { busy: true });

		expect(container.querySelector('credential-inputs-stub')).toHaveAttribute(
			'n8nprojectid',
			'project-1',
		);
		expect(document.activeElement).toBe(container.querySelector('input'));
	});
});
