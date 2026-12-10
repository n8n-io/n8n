import type { InstanceAiAdminSettingsResponse } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';

import CollectionsSandboxCallout from './CollectionsSandboxCallout.vue';

const permissions = vi.hoisted(() => ({ manageInstanceAi: false }));

vi.mock('@/features/ai/instanceAi/instanceAiPermissions', () => ({
	canManageInstanceAi: () => permissions.manageInstanceAi,
}));

const ConnectionDialogStub = {
	props: ['open', 'kind'],
	template:
		'<div data-test-id="connection-dialog-stub" :data-open="String(open)" :data-kind="kind" />',
};

const renderCallout = createComponentRenderer(CollectionsSandboxCallout, {
	global: { stubs: { ConnectionDialog: ConnectionDialogStub } },
});

function sandboxSettings(
	overrides: Partial<InstanceAiAdminSettingsResponse> = {},
): InstanceAiAdminSettingsResponse {
	return {
		sandboxEnabled: false,
		sandboxEnvConfigured: false,
		...overrides,
	} as InstanceAiAdminSettingsResponse;
}

/** An Assistant admin on a self-hosted instance, with the sandbox settings that the callout loads. */
async function renderForAdmin(settings: InstanceAiAdminSettingsResponse) {
	permissions.manageInstanceAi = true;
	mockedStore(useSettingsStore).isModuleActive.mockImplementation(
		(name: string) => name === 'instance-ai',
	);
	const sandboxStore = mockedStore(useInstanceAiSettingsStore);
	sandboxStore.fetch.mockImplementation(async () => {
		sandboxStore.settings = settings;
		return true;
	});

	const rendered = renderCallout();
	await flushPromises();
	return { ...rendered, sandboxStore };
}

describe('CollectionsSandboxCallout', () => {
	beforeEach(() => {
		createTestingPinia();
		permissions.manageInstanceAi = false;
	});

	const ASK_ADMIN = 'Ask an admin to set up a code sandbox.';
	const MODULE_DISABLED =
		'The Assistant module is disabled. Set up the sandbox with environment variables, or enable the module.';

	it.each([
		{
			user: 'a user who cannot manage the Assistant',
			admin: false,
			moduleActive: true,
			cloud: false,
			shown: ASK_ADMIN,
			hidden: MODULE_DISABLED,
		},
		{
			user: 'an admin while the Assistant module is off',
			admin: true,
			moduleActive: false,
			cloud: false,
			shown: MODULE_DISABLED,
			hidden: ASK_ADMIN,
		},
	])(
		'tells $user what to do, with no button and no link',
		async ({ admin, moduleActive, cloud, shown, hidden }) => {
			permissions.manageInstanceAi = admin;
			const settingsStore = mockedStore(useSettingsStore);
			settingsStore.isModuleActive.mockImplementation(
				(name: string) => moduleActive && name === 'instance-ai',
			);
			settingsStore.isCloudDeployment = cloud;
			const sandboxStore = mockedStore(useInstanceAiSettingsStore);

			const { getByTestId, queryByRole } = renderCallout();
			await flushPromises();

			const callout = getByTestId('collections-sandbox-callout');
			expect(callout).toHaveTextContent('Agents need a code sandbox to use collections');
			expect(callout).toHaveTextContent(shown);
			expect(callout).not.toHaveTextContent(hidden);
			expect(queryByRole('button')).toBeNull();
			expect(queryByRole('link')).toBeNull();
			expect(sandboxStore.fetch).not.toHaveBeenCalled();
		},
	);

	it('shows an admin on n8n Cloud no button and no instruction', async () => {
		permissions.manageInstanceAi = true;
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.isModuleActive.mockImplementation((name: string) => name === 'instance-ai');
		settingsStore.isCloudDeployment = true;
		const sandboxStore = mockedStore(useInstanceAiSettingsStore);

		const { getByTestId, queryByRole } = renderCallout();
		await flushPromises();

		const callout = getByTestId('collections-sandbox-callout');
		expect(callout).not.toHaveTextContent(ASK_ADMIN);
		expect(callout).not.toHaveTextContent(MODULE_DISABLED);
		expect(queryByRole('button')).toBeNull();
		expect(sandboxStore.fetch).not.toHaveBeenCalled();
	});

	it('opens the sandbox dialog for an admin without a sandbox connection', async () => {
		const { getByRole, getByTestId, queryByTestId } = await renderForAdmin(sandboxSettings());

		expect(getByTestId('collections-sandbox-callout')).not.toHaveTextContent('Ask an admin');
		expect(queryByTestId('connection-dialog-stub')).toBeNull();

		await userEvent.click(getByRole('button', { name: 'Add sandbox' }));

		expect(getByTestId('connection-dialog-stub')).toHaveAttribute('data-open', 'true');
		expect(getByTestId('connection-dialog-stub')).toHaveAttribute('data-kind', 'sandbox');
	});

	it('turns on the sandbox for an admin whose connection comes from environment variables', async () => {
		const { getByRole, queryByTestId, sandboxStore } = await renderForAdmin(
			sandboxSettings({ sandboxEnvConfigured: true }),
		);

		await userEvent.click(getByRole('button', { name: 'Enable sandbox' }));

		expect(sandboxStore.setField).toHaveBeenCalledWith('sandboxEnabled', true);
		expect(sandboxStore.save).toHaveBeenCalled();
		expect(queryByTestId('connection-dialog-stub')).toBeNull();
	});

	it('shows the environment variable instead of a button when it keeps the sandbox off', async () => {
		const sandboxStore = mockedStore(useInstanceAiSettingsStore);
		sandboxStore.isEnvManagedSwitch.mockImplementation((key) => key === 'sandboxEnabled');

		const { getByTestId, queryByRole } = await renderForAdmin(sandboxSettings());

		expect(getByTestId('collections-sandbox-callout')).toHaveTextContent(
			'N8N_INSTANCE_AI_SANDBOX_ENABLED',
		);
		expect(queryByRole('button')).toBeNull();
	});
});
