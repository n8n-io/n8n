import { PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE } from '@n8n/api-types';
import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import { createComponentRenderer, mockedStore } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import type * as PromotionsApi from '../promotionsSettings.api';
import type { PromotionEnvironmentSummary } from '../promotionsSettings.api';
import PromotionProjectChangeDialog from './PromotionProjectChangeDialog.vue';

const api = vi.hoisted(() => ({
	linkProjectToPromotionEnvironment:
		vi.fn<typeof PromotionsApi.linkProjectToPromotionEnvironment>(),
	unlinkProjectFromPromotionEnvironment:
		vi.fn<typeof PromotionsApi.unlinkProjectFromPromotionEnvironment>(),
}));
vi.mock('../promotionsSettings.api', () => api);

const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', async () => ({
	...(await vi.importActual<object>('vue-router')),
	useRouter: () => ({ push }),
}));

const environment = (direction: 'promote' | 'apply') =>
	({ id: 'environment-staging', name: 'Staging', direction }) as PromotionEnvironmentSummary;
const finance = { id: 'project-finance', name: 'Finance' };
const billing = { id: 'project-billing', name: 'Billing' };

const renderDialog = createComponentRenderer(PromotionProjectChangeDialog, {
	props: { open: true, environment: environment('promote') },
});

const dialog = async () => await screen.findByTestId('promotion-project-change-dialog');

describe('PromotionProjectChangeDialog', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({});
		createTestingPinia();
		api.linkProjectToPromotionEnvironment.mockImplementation(
			async (_context, environmentId, projectId) => ({ environmentId, projectId }),
		);
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
	});

	it.each([
		{
			change: 'add on Promote with a default environment',
			props: { to: finance, defaultEnvironmentName: 'Production' },
			title: 'Use Staging for Finance?',
			text: "Finance will promote to Staging. This will remove Finance's files from the Production repository.",
		},
		{
			change: 'change on Promote with a default environment',
			props: { from: billing, to: finance, defaultEnvironmentName: 'Production' },
			title: 'Use Staging for Finance?',
			text: "Once confirmed, Billing promotes to Production, the default environment. This will remove Billing's files from the Staging repository. Finance will promote to Staging. This will remove Finance's files from the Production repository.",
		},
		{
			change: 'remove on Promote without a default environment',
			props: { from: billing },
			title: 'Stop using Staging for Billing?',
			text: "Once confirmed, Billing can't be promoted until it has another environment. This will remove Billing's files from the Staging repository.",
		},
		{
			change: 'add on Apply with a default environment',
			props: { environment: environment('apply'), to: finance, defaultEnvironmentName: 'Prod' },
			title: 'Use Staging for Finance?',
			text: 'Finance will apply from Staging.',
		},
		{
			change: 'remove on Apply with a default environment',
			props: { environment: environment('apply'), from: billing, defaultEnvironmentName: 'Prod' },
			title: 'Stop using Staging for Billing?',
			text: 'Once confirmed, Billing applies from Prod, the default environment. The previously connected repository stays as is.',
		},
	])(
		'says what happens on $change, and sends nothing before the confirm',
		async ({ props, title, text }) => {
			renderDialog({ props });

			const element = await dialog();

			expect(within(element).getByRole('heading')).toHaveTextContent(title);
			expect(within(element).getByText(text)).toBeVisible();
			expect(api.unlinkProjectFromPromotionEnvironment).not.toHaveBeenCalled();
			expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
		},
	);

	it('removes the old project before it adds the new one', async () => {
		const { emitted } = renderDialog({ props: { from: billing, to: finance } });

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Confirm' }));

		await waitFor(() => expect(emitted('done')).toHaveLength(1));
		expect(api.unlinkProjectFromPromotionEnvironment.mock.invocationCallOrder[0]).toBeLessThan(
			api.linkProjectToPromotionEnvironment.mock.invocationCallOrder[0],
		);
		expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledWith(
			expect.anything(),
			'environment-staging',
			'project-billing',
		);
		expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledWith(
			expect.anything(),
			'environment-staging',
			'project-finance',
		);
	});

	it('cannot close while the request runs', async () => {
		let finish: () => void = () => {};
		api.unlinkProjectFromPromotionEnvironment.mockReturnValue(
			new Promise((resolve) => (finish = () => resolve({}))),
		);
		const { emitted } = renderDialog({ props: { from: billing } });

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Stop using' }));
		await userEvent.keyboard('{Escape}');

		expect(emitted('update:open')).toBeUndefined();
		finish();
		await waitFor(() => expect(emitted('done')).toHaveLength(1));
	});

	it('stays open with the server text and a way to the Inbox when open reviews block the change, and reloads on close', async () => {
		api.unlinkProjectFromPromotionEnvironment.mockRejectedValue(
			new ResponseError('Billing has open promotion reviews in Staging.', {
				httpStatusCode: 409,
				meta: { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE },
			}),
		);
		const { emitted } = renderDialog({ props: { from: billing } });
		const element = await dialog();

		await userEvent.click(within(element).getByRole('button', { name: 'Stop using' }));

		expect(await within(element).findByTestId('promotion-project-change-error')).toHaveTextContent(
			'Billing has open promotion reviews in Staging.',
		);
		await userEvent.click(within(element).getByRole('button', { name: 'Open the Inbox' }));
		expect(push).toHaveBeenCalledWith({ name: INBOX_VIEW });
		await userEvent.click(within(element).getByRole('button', { name: 'Cancel' }));
		expect(emitted('update:open')).toEqual([[false]]);
		expect(emitted('outdated')).toHaveLength(1);
	});

	it('says that the old project was removed and why the new one was not added, and only adds on the next confirm', async () => {
		api.linkProjectToPromotionEnvironment.mockRejectedValueOnce(
			new Error('Git authentication failed. Check the provider credentials.'),
		);
		const { emitted } = renderDialog({
			props: { from: billing, to: finance, defaultEnvironmentName: 'Production' },
		});
		const element = await dialog();

		await userEvent.click(within(element).getByRole('button', { name: 'Confirm' }));

		expect(await within(element).findByTestId('promotion-project-change-error')).toHaveTextContent(
			"Billing was removed from Staging. Finance wasn't added: Git authentication failed. Check the provider credentials.",
		);
		expect(element).not.toHaveTextContent('Once confirmed, Billing');

		await userEvent.click(within(element).getByRole('button', { name: 'Confirm' }));

		await waitFor(() => expect(emitted('done')).toHaveLength(1));
		expect(api.unlinkProjectFromPromotionEnvironment).toHaveBeenCalledTimes(1);
		expect(api.linkProjectToPromotionEnvironment).toHaveBeenCalledTimes(2);
	});

	it('says that the repository still holds the old project when its removal failed, also after a partial failure and the retry', async () => {
		api.unlinkProjectFromPromotionEnvironment.mockResolvedValue({
			warnings: [{ message: 'The repository still holds the project.' }],
		});
		api.linkProjectToPromotionEnvironment.mockRejectedValueOnce(new Error('Network error.'));
		const { emitted } = renderDialog({ props: { from: billing, to: finance } });
		const element = await dialog();

		await userEvent.click(within(element).getByRole('button', { name: 'Confirm' }));

		expect(await within(element).findByTestId('promotion-project-change-error')).toHaveTextContent(
			"Billing was removed from Staging. Finance wasn't added: Network error. The files of Billing are still in the Staging repository, because the Git host rejected the change. Remove them by hand if needed.",
		);

		await userEvent.click(within(element).getByRole('button', { name: 'Confirm' }));

		await waitFor(() => expect(emitted('done')).toEqual([[true, false]]));
	});
});
