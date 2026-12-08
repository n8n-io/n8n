import type { PromotionSettings } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import type * as PromotionsApi from '../promotions.api';
import PromotionReviewsSection from './PromotionReviewsSection.vue';

const api = vi.hoisted(() => ({
	getPromotionSettings: vi.fn<typeof PromotionsApi.getPromotionSettings>(),
	updatePromotionSettings: vi.fn<typeof PromotionsApi.updatePromotionSettings>(),
}));
vi.mock('../promotions.api', () => api);

const { showError, showToast } = vi.hoisted(() => ({
	showError: vi.fn(),
	showToast: vi.fn(),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showToast }),
}));

const stored: PromotionSettings = {
	whoCanPromote: 'instanceAdmins',
	whoCanApprove: 'instanceAdmins',
	whoCanApply: 'instanceAdmins',
	requireApproval: 'whenConfigured',
	projectEnvironments: false,
};

const renderSection = createComponentRenderer(PromotionReviewsSection);

async function enabledSelect() {
	const select = await screen.findByRole('combobox', { name: 'Require approval' });
	await waitFor(() => expect(select).toBeEnabled());
	return select;
}

beforeEach(() => {
	vi.resetAllMocks();
	createTestingPinia();
	api.getPromotionSettings.mockResolvedValue(stored);
	api.updatePromotionSettings.mockImplementation(async (_context, change) => ({
		...stored,
		...change,
	}));
});

it('saves only the chosen approval option', async () => {
	renderSection();

	await userEvent.click(await enabledSelect());
	await userEvent.click(await screen.findByRole('option', { name: 'Always required' }));

	expect(api.updatePromotionSettings).toHaveBeenCalledWith(expect.anything(), {
		requireApproval: 'alwaysRequired',
	});
	await waitFor(() =>
		expect(showToast).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', title: 'Approval setting updated' }),
		),
	);
	// Who can approve is left out on purpose until roles decide it.
	expect(screen.getAllByRole('combobox')).toHaveLength(1);
});

it('shows the stored value again when the save fails', async () => {
	api.updatePromotionSettings.mockRejectedValue(new Error('Request failed'));
	renderSection();

	await userEvent.click(await enabledSelect());
	await userEvent.click(await screen.findByRole('option', { name: 'Always required' }));

	await waitFor(() =>
		expect(showError).toHaveBeenCalledWith(
			expect.any(Error),
			'Failed to update promotion review settings',
		),
	);
	expect(screen.getByRole('combobox', { name: 'Require approval' })).toHaveTextContent(
		'Set per environment',
	);
});

it('keeps the select disabled when the settings cannot load', async () => {
	api.getPromotionSettings.mockRejectedValue(new Error('Request failed'));
	renderSection();

	await waitFor(() => expect(showError).toHaveBeenCalled());
	expect(screen.getByRole('combobox', { name: 'Require approval' })).toBeDisabled();
});
