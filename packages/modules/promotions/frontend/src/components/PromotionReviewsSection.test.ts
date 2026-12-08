import type { PromotionSettings } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import type * as PromotionsApi from '../promotions.api';
import type * as PromotionsSettingsApi from '../promotionsSettings.api';
import type { PromotionEnvironmentSummary } from '../promotionsSettings.api';
import PromotionReviewsSection from './PromotionReviewsSection.vue';

const api = vi.hoisted(() => ({
	getPromotionSettings: vi.fn<typeof PromotionsApi.getPromotionSettings>(),
	updatePromotionSettings: vi.fn<typeof PromotionsApi.updatePromotionSettings>(),
}));
vi.mock('../promotions.api', () => api);

const settingsApi = vi.hoisted(() => ({
	fetchPromotionEnvironments: vi.fn<typeof PromotionsSettingsApi.fetchPromotionEnvironments>(),
}));
vi.mock('../promotionsSettings.api', () => settingsApi);

const environment = (
	direction: 'promote' | 'apply',
	type: 'gitlab' | 'git',
): PromotionEnvironmentSummary =>
	({ direction, provider: { type } }) as unknown as PromotionEnvironmentSummary;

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
	reviewsEnabled: true,
	requireApproval: 'whenConfigured',
	projectEnvironments: false,
};

const renderSection = createComponentRenderer(PromotionReviewsSection);

async function enabledToggle() {
	const toggle = await screen.findByRole('switch', { name: 'Enable promotion reviews' });
	await waitFor(() => expect(toggle).toBeEnabled());
	return toggle;
}

beforeEach(() => {
	vi.resetAllMocks();
	createTestingPinia();
	api.getPromotionSettings.mockResolvedValue(stored);
	settingsApi.fetchPromotionEnvironments.mockResolvedValue([]);
	api.updatePromotionSettings.mockImplementation(async (_context, change) => ({
		...stored,
		...change,
	}));
});

it('shows the approval rows only while reviews are on', async () => {
	api.getPromotionSettings.mockResolvedValue({ ...stored, reviewsEnabled: false });
	renderSection();

	const toggle = await enabledToggle();
	expect(toggle).not.toBeChecked();
	expect(screen.queryByRole('combobox', { name: 'Require approval' })).toBeNull();

	await userEvent.click(toggle);

	expect(api.updatePromotionSettings).toHaveBeenCalledWith(expect.anything(), {
		reviewsEnabled: true,
	});
	expect(await screen.findByRole('combobox', { name: 'Require approval' })).toBeVisible();
	// Who can approve is left out on purpose until roles decide it.
	expect(screen.getAllByRole('combobox')).toHaveLength(1);
});

it('asks before it turns reviews off', async () => {
	renderSection();

	await userEvent.click(await enabledToggle());

	expect(api.updatePromotionSettings).not.toHaveBeenCalled();
	await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

	expect(api.updatePromotionSettings).toHaveBeenCalledWith(expect.anything(), {
		reviewsEnabled: false,
	});
	await waitFor(() =>
		expect(screen.queryByRole('combobox', { name: 'Require approval' })).toBeNull(),
	);
});

it('saves only the chosen approval option', async () => {
	renderSection();
	await enabledToggle();

	await userEvent.click(screen.getByRole('combobox', { name: 'Require approval' }));
	await userEvent.click(await screen.findByRole('option', { name: 'Always required' }));

	expect(api.updatePromotionSettings).toHaveBeenCalledWith(expect.anything(), {
		requireApproval: 'alwaysRequired',
	});
});

it('keeps the controls disabled when the settings cannot load', async () => {
	api.getPromotionSettings.mockRejectedValue(new Error('Request failed'));
	renderSection();

	await waitFor(() =>
		expect(showError).toHaveBeenCalledWith(
			expect.any(Error),
			'Failed to load promotion review settings',
		),
	);
	expect(screen.getByRole('switch', { name: 'Enable promotion reviews' })).toBeDisabled();
});

it.each([
	{ environments: [environment('promote', 'git')], shown: true },
	{ environments: [environment('promote', 'gitlab')], shown: false },
	{ environments: [environment('apply', 'git')], shown: false },
])(
	'warns about Generic Git only for a Generic Git Promote environment ($environments.0.direction, $environments.0.provider.type)',
	async ({ environments, shown }) => {
		settingsApi.fetchPromotionEnvironments.mockResolvedValue(environments);
		renderSection();
		await enabledToggle();

		await waitFor(() => expect(settingsApi.fetchPromotionEnvironments).toHaveBeenCalled());
		if (shown) {
			expect(await screen.findByText('Generic Git only pushes the branch.')).toBeVisible();
		} else {
			expect(screen.queryByText('Generic Git only pushes the branch.')).toBeNull();
		}
	},
);

it('hides the Generic Git warning while reviews are off', async () => {
	api.getPromotionSettings.mockResolvedValue({ ...stored, reviewsEnabled: false });
	settingsApi.fetchPromotionEnvironments.mockResolvedValue([environment('promote', 'git')]);
	renderSection();
	await enabledToggle();

	await waitFor(() => expect(settingsApi.fetchPromotionEnvironments).toHaveBeenCalled());
	expect(screen.queryByText('Generic Git only pushes the branch.')).toBeNull();
});
