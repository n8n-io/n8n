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

const promoteEnvironment = (type: 'gitlab' | 'git'): PromotionEnvironmentSummary =>
	({ direction: 'promote', provider: { type } }) as unknown as PromotionEnvironmentSummary;

const GENERIC_GIT_NOTE =
	"Generic Git doesn't support reviews. Environments that use a Generic Git repository can promote without a review, even when approval is always required.";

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
	await userEvent.click(await screen.findByRole('button', { name: 'Disable reviews' }));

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

it('keeps reviews on when the disable confirmation is cancelled', async () => {
	renderSection();
	const toggle = await enabledToggle();

	await userEvent.click(toggle);
	await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

	expect(api.updatePromotionSettings).not.toHaveBeenCalled();
	expect(toggle).toBeChecked();
	expect(screen.getByRole('combobox', { name: 'Require approval' })).toBeVisible();
});

describe('when a save fails', () => {
	beforeEach(() => {
		api.getPromotionSettings.mockResolvedValueOnce({ ...stored, reviewsEnabled: false });
		api.updatePromotionSettings.mockRejectedValue(new Error('Save failed'));
	});

	async function turnOnAndFail() {
		renderSection();
		const toggle = await enabledToggle();
		await userEvent.click(toggle);
		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(
				expect.any(Error),
				"Couldn't save promotion review settings",
			),
		);
		await waitFor(() => expect(toggle).toBeEnabled());
		expect(showToast).not.toHaveBeenCalled();
		return toggle;
	}

	it('shows what the server stored', async () => {
		// The server saved the change and failed after it.
		api.getPromotionSettings.mockResolvedValueOnce({ ...stored, reviewsEnabled: true });

		expect(await turnOnAndFail()).toBeChecked();
	});

	it('goes back to the previous value when the settings cannot be read again', async () => {
		api.getPromotionSettings.mockRejectedValueOnce(new Error('Request failed'));

		expect(await turnOnAndFail()).not.toBeChecked();
	});
});

it('keeps the controls disabled when the settings cannot load', async () => {
	api.getPromotionSettings.mockRejectedValue(new Error('Request failed'));
	renderSection();

	await waitFor(() =>
		expect(showError).toHaveBeenCalledWith(
			expect.any(Error),
			"Couldn't load promotion review settings",
		),
	);
	expect(screen.getByRole('switch', { name: 'Enable promotion reviews' })).toBeDisabled();
});

it.each([
	{ type: 'git' as const, shown: true },
	{ type: 'gitlab' as const, shown: false },
])('shows the note only for a Generic Git Promote environment ($type)', async ({ type, shown }) => {
	settingsApi.fetchPromotionEnvironments.mockResolvedValue([promoteEnvironment(type)]);
	renderSection();
	await enabledToggle();

	await waitFor(() =>
		expect(settingsApi.fetchPromotionEnvironments).toHaveBeenCalledWith(expect.anything(), {
			direction: 'promote',
		}),
	);
	if (shown) {
		expect(await screen.findByText(GENERIC_GIT_NOTE)).toBeVisible();
	} else {
		expect(screen.queryByText(GENERIC_GIT_NOTE)).toBeNull();
	}
});

it('hides the note while reviews are off', async () => {
	api.getPromotionSettings.mockResolvedValue({ ...stored, reviewsEnabled: false });
	settingsApi.fetchPromotionEnvironments.mockResolvedValue([promoteEnvironment('git')]);
	renderSection();
	await enabledToggle();

	await waitFor(() => expect(settingsApi.fetchPromotionEnvironments).toHaveBeenCalled());
	expect(screen.queryByText(GENERIC_GIT_NOTE)).toBeNull();
});
