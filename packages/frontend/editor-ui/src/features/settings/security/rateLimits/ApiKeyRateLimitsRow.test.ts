import type { PublicApiRateLimitSettingsResponse } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';

import ApiKeyRateLimitsRow from './ApiKeyRateLimitsRow.vue';
import { RATE_LIMIT_ROW_KEYS } from './rateLimits';

const getSettings = vi.fn();
const updateSettings = vi.fn();

vi.mock('@n8n/rest-api-client/api/public-api-rate-limit-settings', () => ({
	getPublicApiRateLimitSettings: (...args: unknown[]) => getSettings(...args),
	updatePublicApiRateLimitSettings: (...args: unknown[]) => updateSettings(...args),
}));

const showToast = vi.fn();
const showError = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showToast, showError }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const defaults = {
	globalReadLimit: 1200,
	globalReadWindowSeconds: 60,
	globalWriteLimit: 600,
	globalWriteWindowSeconds: 60,
	endpointReadLimit: 1000,
	endpointReadWindowSeconds: 60,
	endpointWriteLimit: 500,
	endpointWriteWindowSeconds: 60,
};

const response = (
	overrides: Partial<PublicApiRateLimitSettingsResponse> = {},
): PublicApiRateLimitSettingsResponse => ({
	enabled: false,
	...defaults,
	defaults,
	envManagedFields: [],
	...overrides,
});

const { defaults: _defaults, envManagedFields: _envManagedFields, ...settingsOf } = response();

const pinia = createTestingPinia();
setActivePinia(pinia);
const settingsStore = mockedStore(useSettingsStore);

const renderRow = createComponentRenderer(ApiKeyRateLimitsRow, { pinia });

async function renderLoaded(overrides: Partial<PublicApiRateLimitSettingsResponse> = {}) {
	getSettings.mockResolvedValue(response(overrides));
	const result = renderRow();
	await waitFor(() => expect(result.getByTestId('rate-limits-row')).toBeInTheDocument());
	return result;
}

const limitInput = (row: string) =>
	screen.getByTestId<HTMLInputElement>(`rate-limits-limit-${row}`);

async function clearAllLimits() {
	for (const row of RATE_LIMIT_ROW_KEYS) {
		await userEvent.clear(limitInput(row));
	}
}

describe('ApiKeyRateLimitsRow', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		settingsStore.isPublicApiEnabled = true;
		updateSettings.mockImplementation(async (_context, data) => response(data));
	});

	describe('the row', () => {
		it('names the row after the API limits', async () => {
			const { getByTestId } = await renderLoaded();

			expect(getByTestId('rate-limits-row')).toHaveTextContent(
				'API limitsSet API limits for every API key on the instance.',
			);
		});

		it('shows no limits while rate limiting is off', async () => {
			const { getByTestId, queryByTestId } = await renderLoaded();

			expect(getByTestId('rate-limits-count')).toHaveTextContent('No limits');
			expect(queryByTestId('rate-limits-locked-label')).not.toBeInTheDocument();
			expect(queryByTestId('rate-limits-locked-reason')).not.toBeInTheDocument();
		});

		it('counts the limits that are set while rate limiting is on', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true, endpointWriteLimit: 0 });

			expect(getByTestId('rate-limits-count')).toHaveTextContent('3 limits');
		});

		it('hides the row and shows an error when the settings cannot be loaded', async () => {
			getSettings.mockRejectedValue(new Error('boom'));
			const { queryByTestId } = renderRow();

			await waitFor(() => expect(showError).toHaveBeenCalled());
			expect(queryByTestId('rate-limits-row')).not.toBeInTheDocument();
		});

		it('shows an error when the settings cannot be saved', async () => {
			updateSettings.mockRejectedValue(new Error('boom'));
			const { getByTestId } = await renderLoaded({ enabled: true });

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.click(screen.getByTestId('rate-limits-save'));

			await waitFor(() => expect(showError).toHaveBeenCalled());
			expect(getByTestId('rate-limits-count')).toHaveTextContent('4 limits');
		});
	});

	describe('the dialog', () => {
		it('describes the limits in the dialog', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));

			expect(
				screen.getByText(
					'Limits how many requests each API key can make. Requests over the limit get a 429 response until it resets.',
				),
			).toBeInTheDocument();
		});

		it('shows the reset icon on the reset all button', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true, globalReadLimit: 5 });

			await userEvent.click(getByTestId('rate-limits-row'));

			expect(
				screen.getByTestId('rate-limits-reset-all').querySelector('[data-icon="undo-2"]'),
			).not.toBeNull();
		});

		it('names each limit and window input after its group and kind', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));

			expect(limitInput('endpointWrite')).toHaveAccessibleName('Individual endpoints: Write limit');
			expect(screen.getByTestId('rate-limits-window-globalRead')).toHaveAccessibleName(
				'All endpoints: Read window in seconds',
			);
		});

		it('opens the dialog with the stored values and turns rate limiting on when saved', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));

			expect(limitInput('globalRead').value).toBe('1200');
			await userEvent.click(screen.getByTestId('rate-limits-save'));

			await waitFor(() =>
				expect(updateSettings).toHaveBeenCalledWith({}, { ...settingsOf, enabled: true }),
			);
			expect(getByTestId('rate-limits-count')).toHaveTextContent('4 limits');
		});

		it('opens the edit dialog after the limits are turned on', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.click(screen.getByTestId('rate-limits-save'));
			await waitFor(() => expect(getByTestId('rate-limits-count')).toHaveTextContent('4 limits'));
			await userEvent.click(getByTestId('rate-limits-row'));

			expect(await screen.findByText('Edit API key rate limits')).toBeInTheDocument();
			expect(screen.getByTestId('rate-limits-save')).toHaveTextContent('Save changes');
		});

		it('keeps rate limiting off when the dialog is cancelled', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.click(screen.getByTestId('rate-limits-cancel'));

			expect(updateSettings).not.toHaveBeenCalled();
			expect(getByTestId('rate-limits-count')).toHaveTextContent('No limits');
		});

		it('does not turn rate limiting on while no limit is set', async () => {
			const { getByTestId } = await renderLoaded();

			await userEvent.click(getByTestId('rate-limits-row'));
			await clearAllLimits();

			const save = screen.getByTestId('rate-limits-save');
			expect(save).toBeDisabled();
			await userEvent.hover(save.parentElement!);
			expect(
				await screen.findByText('Set at least one limit to enable rate limiting.'),
			).toBeInTheDocument();
		});

		it('turns rate limiting off when every limit is cleared in the edit dialog', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true });

			await userEvent.click(getByTestId('rate-limits-row'));
			await clearAllLimits();
			const save = screen.getByTestId('rate-limits-save');
			expect(save).toHaveTextContent('Disable limits');
			await userEvent.click(save);

			await waitFor(() =>
				expect(updateSettings).toHaveBeenCalledWith(
					{},
					{
						...settingsOf,
						enabled: false,
						globalReadLimit: 0,
						globalWriteLimit: 0,
						endpointReadLimit: 0,
						endpointWriteLimit: 0,
					},
				),
			);
		});

		it('shows an error for an invalid limit and does not save', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true });

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.clear(limitInput('globalRead'));
			await userEvent.type(limitInput('globalRead'), 'abc');
			await userEvent.tab();
			await userEvent.click(screen.getByTestId('rate-limits-save'));

			expect(screen.getByTestId('rate-limits-error-globalRead')).toHaveTextContent(
				'Enter a whole number, 1 or more.',
			);
			expect(screen.getByText('Fix the highlighted fields.')).toBeInTheDocument();
			expect(updateSettings).not.toHaveBeenCalled();
		});

		it('warns when a per-endpoint limit is above the all-endpoints limit', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true });

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.clear(limitInput('endpointRead'));
			await userEvent.type(limitInput('endpointRead'), '5000');

			expect(screen.getByTestId('rate-limits-warning-endpointRead')).toHaveTextContent(
				'Higher than the all-endpoints limit, so it never applies.',
			);
		});
	});

	describe('environment variables', () => {
		it('locks a field that an environment variable sets', async () => {
			const { getByTestId } = await renderLoaded({
				enabled: true,
				envManagedFields: ['enabled', 'globalReadLimit'],
			});

			await userEvent.click(getByTestId('rate-limits-row'));
			expect(limitInput('globalRead')).toBeDisabled();
			expect(limitInput('globalWrite')).not.toBeDisabled();
		});

		it('does not offer to turn rate limiting off when an environment variable turns it on', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true, envManagedFields: ['enabled'] });

			await userEvent.click(getByTestId('rate-limits-row'));
			await clearAllLimits();

			const save = screen.getByTestId('rate-limits-save');
			expect(save).not.toHaveTextContent('Disable limits');
			expect(save).toBeDisabled();
			await userEvent.hover(save.parentElement!);
			expect(
				await screen.findByText(
					'These limits are set through an environment variable. To change them or turn them off, edit the variable.',
				),
			).toBeInTheDocument();
			expect(
				screen.queryByText('Set at least one limit to enable rate limiting.'),
			).not.toBeInTheDocument();
		});

		it('resets the editable field of a row whose other field is locked', async () => {
			const { getByTestId } = await renderLoaded({
				enabled: true,
				globalReadWindowSeconds: 30,
				envManagedFields: ['globalReadWindowSeconds'],
			});

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.clear(limitInput('globalRead'));
			await userEvent.type(limitInput('globalRead'), '5');
			const reset = screen.getByTestId('rate-limits-reset-globalRead');
			expect(reset).toHaveAccessibleName('Reset to default: 1,200 / 30 s');
			await userEvent.click(reset);

			expect(limitInput('globalRead').value).toBe('1200');
			expect(screen.getByTestId<HTMLInputElement>('rate-limits-window-globalRead').value).toBe(
				'30',
			);
		});

		it('locks the row and explains why when an environment variable turns the limits off', async () => {
			const { getByTestId } = await renderLoaded({ envManagedFields: ['enabled'] });
			const row = getByTestId('rate-limits-row');

			await userEvent.click(row);

			expect(row).toHaveAttribute('aria-disabled', 'true');
			expect(screen.queryByTestId('rate-limits-dialog')).not.toBeInTheDocument();
			expect(getByTestId('rate-limits-locked-label')).toHaveTextContent(
				'Managed via environment variables',
			);
			expect(row).toHaveAccessibleDescription(
				'An environment variable turns these limits off. To turn them on, edit the variable.',
			);

			await userEvent.hover(getByTestId('rate-limits-count'));

			// One copy for screen readers, one in the tooltip.
			await waitFor(() =>
				expect(
					screen.getAllByText(
						'An environment variable turns these limits off. To turn them on, edit the variable.',
					),
				).toHaveLength(2),
			);
		});

		it('explains how to change a limit that an environment variable sets', async () => {
			const { getByTestId } = await renderLoaded({
				enabled: true,
				envManagedFields: ['globalReadLimit'],
			});

			await userEvent.click(getByTestId('rate-limits-row'));
			await userEvent.hover(limitInput('globalRead').parentElement!);

			expect(
				await screen.findByText(
					'This limit is set by an environment variable. To change it, edit the variable.',
				),
			).toBeInTheDocument();
		});
	});

	describe('API keys turned off', () => {
		beforeEach(() => {
			settingsStore.isPublicApiEnabled = false;
		});

		it('locks the row and explains that the limits do not apply', async () => {
			const { getByTestId } = await renderLoaded({ enabled: true });
			const row = getByTestId('rate-limits-row');

			await userEvent.click(row);

			expect(row).toHaveAttribute('aria-disabled', 'true');
			expect(screen.queryByTestId('rate-limits-dialog')).not.toBeInTheDocument();
			expect(getByTestId('rate-limits-locked-label')).toHaveTextContent('API keys are off');
			expect(row).toHaveAccessibleDescription(
				'API keys are turned off on this instance, so these limits do not apply.',
			);

			await userEvent.hover(getByTestId('rate-limits-count'));

			// One copy for screen readers, one in the tooltip.
			await waitFor(() =>
				expect(
					screen.getAllByText(
						'API keys are turned off on this instance, so these limits do not apply.',
					),
				).toHaveLength(2),
			);
		});
	});
});
