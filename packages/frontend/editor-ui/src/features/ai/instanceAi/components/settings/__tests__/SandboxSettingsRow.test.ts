import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import SandboxSettingsRow from '@/features/ai/instanceAi/components/settings/SandboxSettingsRow.vue';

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
		store.$patch({ settings: { sandboxProvider: 'n8n-sandbox', ...overrides } as never });
	}

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		store = useInstanceAiSettingsStore();
	});

	const daytona = { sandboxProvider: 'daytona', daytonaCredentialId: 'id' };
	const n8nSandbox = { n8nSandboxCredentialId: 'id' };
	const fromEnv = { sandboxEnvConfigured: true };

	// The Assistant page shows the row under a "Code sandbox" section title
	it.each([
		['no sandbox', {}, 'settings.n8nAgent.sandbox.missing.title'],
		['a Daytona sandbox', { ...daytona, sandboxEnabled: true }, 'Daytona'],
		['an n8n sandbox', { ...n8nSandbox, sandboxEnabled: true }, 'n8n Sandbox Service'],
		[
			'an environment sandbox',
			{ ...fromEnv, sandboxEnabled: true },
			'settings.n8nAgent.sandbox.env.title',
		],
		['an environment sandbox that is off', fromEnv, 'settings.n8nAgent.sandbox.off.title'],
		['a saved sandbox that is off', n8nSandbox, 'settings.n8nAgent.sandbox.off.title'],
	])('names %s in the title of a row under a section title', (_case, settings, title) => {
		setSettings(settings);
		const { getByTestId } = renderRow({ props: { titled: true } });

		expect(getByTestId('n8n-agent-sandbox-title')).toHaveTextContent(title);
	});

	it.each([
		[{}, 'settings.n8nAgent.sandbox.missing.hint'],
		[{ ...n8nSandbox, sandboxEnabled: true }, 'generic.configure'],
	])('does not repeat the title in the rest of the row (%#)', (settings, text) => {
		setSettings(settings);
		const { getByTestId } = renderRow({ props: { titled: true } });

		expect(getByTestId('n8n-agent-sandbox-row')).toHaveTextContent(text);
	});

	it('opens the dialog of a saved sandbox on a click on its row', async () => {
		setSettings({ ...n8nSandbox, sandboxEnabled: true });
		const { emitted, getByTestId } = renderRow();

		await userEvent.click(getByTestId('n8n-agent-sandbox-row'));

		expect(emitted().configure).toEqual([[]]);
	});
});
