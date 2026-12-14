import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import { useInstanceAiSettingsStore } from '../../../instanceAiSettings.store';
import SandboxSettingsRow from '../SandboxSettingsRow.vue';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({ addEventListener: vi.fn() }),
}));

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn().mockReturnValue(true),
}));

const renderRow = createComponentRenderer(SandboxSettingsRow);

describe('SandboxSettingsRow', () => {
	let store: ReturnType<typeof useInstanceAiSettingsStore>;

	function setSettings(overrides: Record<string, unknown>) {
		store.$patch({
			settings: {
				enabled: true,
				permissions: {},
				sandboxEnabled: false,
				sandboxProvider: 'n8n-sandbox',
				daytonaCredentialId: null,
				n8nSandboxCredentialId: null,
				searchCredentialId: null,
				modelCredentialId: null,
				modelName: null,
				modelEnvConfigured: false,
				sandboxEnvConfigured: false,
				searchEnvConfigured: false,
				...overrides,
			} as never,
		});
	}

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		store = useInstanceAiSettingsStore();
	});

	it('asks for a sandbox when none is set', async () => {
		setSettings({});
		const { emitted, getByTestId, queryByTestId } = renderRow();

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(
			'settings.n8nAgent.sandbox.missing.title',
		);
		expect(getByTestId('n8n-agent-sandbox-row')).toHaveTextContent(
			'settings.n8nAgent.sandbox.missing.description',
		);
		expect(queryByTestId('settings-row-configure')).toBeNull();
		await userEvent.click(getByTestId('n8n-agent-sandbox-add'));

		expect(emitted().configure).toEqual([[]]);
	});

	it.each([
		['daytona', { daytonaCredentialId: 'credential-id' }, 'Daytona'],
		['n8n-sandbox', { n8nSandboxCredentialId: 'credential-id' }, 'n8n Sandbox Service'],
	])('names the %s provider of a sandbox that is set in Settings', async (provider, ids, label) => {
		setSettings({ sandboxEnabled: true, sandboxProvider: provider, ...ids });
		const { emitted, getByTestId } = renderRow();

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(label);
		const row = getByTestId('n8n-agent-sandbox-row');
		expect(row).toHaveTextContent('settings.n8nAgent.sandbox.set.description');
		// The title has the provider, so the affordance does not repeat it
		expect(getByTestId('settings-row-configure')).toHaveTextContent('generic.configure');
		await userEvent.click(row);

		expect(emitted().configure).toEqual([[]]);
	});

	it('shows a sandbox from environment variables as a connection that the page cannot change', async () => {
		setSettings({ sandboxEnabled: true, sandboxEnvConfigured: true });
		const { emitted, getByTestId } = renderRow();

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(
			'settings.n8nAgent.sandbox.env.title',
		);
		const row = getByTestId('n8n-agent-sandbox-row');
		expect(row).toHaveTextContent('settings.n8nAgent.sandbox.env.description');
		expect(getByTestId('n8n-agent-sandbox-env-value')).toHaveTextContent(
			'instanceAi.onboarding.foundOnServer',
		);
		await userEvent.click(row);

		expect(emitted().configure).toBeUndefined();
	});

	it('says that an environment sandbox is turned off, and offers to enable it', async () => {
		setSettings({ sandboxEnabled: false, sandboxEnvConfigured: true });
		const { emitted, getByTestId } = renderRow();

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(
			'settings.n8nAgent.sandbox.off.title',
		);
		await userEvent.click(getByTestId('n8n-agent-sandbox-enable'));

		expect(emitted().enable).toEqual([[]]);
	});

	it('says that a saved sandbox is turned off', () => {
		setSettings({ sandboxEnabled: false, n8nSandboxCredentialId: 'credential-id' });
		const { getByTestId } = renderRow();

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(
			'settings.n8nAgent.sandbox.off.title',
		);
		expect(getByTestId('n8n-agent-sandbox-add')).toBeVisible();
	});
});
