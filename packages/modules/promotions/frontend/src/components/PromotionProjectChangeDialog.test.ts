import { PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE } from '@n8n/api-types';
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

vi.mock('vue-router', async () => ({
	...(await vi.importActual<object>('vue-router')),
	useRouter: () => ({ push: vi.fn() }),
}));

const promote = {
	id: 'environment-billings',
	name: 'Prod - Billings',
	direction: 'promote',
} as PromotionEnvironmentSummary;
const apply = { ...promote, direction: 'apply' } as PromotionEnvironmentSummary;
const billing = { id: 'project-billing', name: 'Billing' };
const analytics = { id: 'project-analytics', name: 'Analytics' };

const renderDialog = createComponentRenderer(PromotionProjectChangeDialog, {
	props: { open: true },
});

const dialog = async () => await screen.findByTestId('promotion-project-change-dialog');

describe('PromotionProjectChangeDialog', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		createTestingPinia();
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings = {
			...settingsStore.settings,
			inbox: { enabled: true, availableTypes: [], failedTypes: [] },
		};
	});

	it.each([
		{
			case: 'add on Promote, with a default instance environment',
			props: { environment: promote, to: billing, instanceEnvironmentName: 'Production' },
			title: 'Use Prod - Billings for Billing?',
			body: "Billing will promote to Prod - Billings. This will remove Billing's files from the Production repository.",
			action: 'Confirm',
		},
		{
			case: 'add on Promote, without a default instance environment',
			props: { environment: promote, to: billing },
			title: 'Use Prod - Billings for Billing?',
			body: 'Billing will promote to Prod - Billings.',
			action: 'Confirm',
		},
		{
			case: 'add on Apply, with a default instance environment',
			props: { environment: apply, to: billing, instanceEnvironmentName: 'Staging' },
			title: 'Use Prod - Billings for Billing?',
			body: 'Billing will apply from Prod - Billings.',
			action: 'Confirm',
		},
		{
			case: 'change on Promote',
			props: {
				environment: promote,
				from: billing,
				to: analytics,
				instanceEnvironmentName: 'Production',
			},
			title: 'Use Prod - Billings for Analytics?',
			body: 'Once confirmed, Billing promotes to Production, the default instance environment. The previously connected repository stays as is. Analytics will promote to Prod - Billings.',
			action: 'Confirm',
		},
		{
			case: 'remove on Promote, with a default instance environment',
			props: { environment: promote, from: billing, instanceEnvironmentName: 'Production' },
			title: 'Stop using Prod - Billings for Billing?',
			body: 'Once confirmed, Billing promotes to Production, the default instance environment. The previously connected repository stays as is.',
			action: 'Stop using',
		},
		{
			case: 'remove on Apply, without a default instance environment',
			props: { environment: apply, from: billing },
			title: 'Stop using Prod - Billings for Billing?',
			body: "Once confirmed, Billing can't be applied until it has another environment. The previously connected repository stays as is.",
			action: 'Stop using',
		},
	])('says what happens before the $case', async ({ props, title, body, action }) => {
		renderDialog({ props });

		const element = await dialog();

		expect(within(element).getByRole('heading', { name: title })).toBeVisible();
		expect(within(element).getByText(body)).toBeVisible();
		const button = within(element).getByRole('button', { name: action });
		expect(button.className.includes('destructive')).toBe(action === 'Stop using');
	});

	it('removes the old project first, then adds the picked one, and reports the picked project', async () => {
		const order: string[] = [];
		api.unlinkProjectFromPromotionEnvironment.mockImplementation(async (_, environmentId, id) => {
			order.push(`unlink ${environmentId} ${id}`);
		});
		api.linkProjectToPromotionEnvironment.mockImplementation(async (_, environmentId, id) => {
			order.push(`link ${environmentId} ${id}`);
			return { environmentId, projectId: id };
		});
		const { emitted } = renderDialog({
			props: { environment: promote, from: billing, to: analytics },
		});

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Confirm' }));

		await waitFor(() => expect(emitted().done).toEqual([[analytics]]));
		expect(order).toEqual([
			'unlink environment-billings project-billing',
			'link environment-billings project-analytics',
		]);
	});

	it('reports no project after a removal and sends no add request', async () => {
		api.unlinkProjectFromPromotionEnvironment.mockResolvedValue(undefined);
		const { emitted } = renderDialog({ props: { environment: promote, from: billing } });

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Stop using' }));

		await waitFor(() => expect(emitted().done).toEqual([[undefined]]));
		expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
	});

	it('stays open with the server text and a way to the Inbox when the server refuses, and asks for a reload on close', async () => {
		const refused = new ResponseError(
			'Billing has open promotion reviews in Prod - Billings. Close them, then try again.',
			{ httpStatusCode: 409, meta: { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE } },
		);
		api.unlinkProjectFromPromotionEnvironment.mockResolvedValue(undefined);
		api.linkProjectToPromotionEnvironment.mockRejectedValue(refused);
		const { emitted } = renderDialog({
			props: { environment: promote, from: billing, to: analytics },
		});
		const element = await dialog();

		await userEvent.click(within(element).getByRole('button', { name: 'Confirm' }));

		expect(await within(element).findByRole('alert')).toHaveTextContent(refused.message);
		expect(within(element).getByRole('button', { name: 'Open the Inbox' })).toBeVisible();
		expect(emitted().done).toBeUndefined();
		await userEvent.click(within(element).getByRole('button', { name: 'Cancel' }));
		expect(emitted()['update:open']).toEqual([[false]]);
		expect(emitted().outdated).toEqual([[]]);
	});

	it('stays open while the request runs, so the result is not lost', async () => {
		type Linked = Awaited<ReturnType<typeof PromotionsApi.linkProjectToPromotionEnvironment>>;
		const request = Promise.withResolvers<Linked>();
		api.linkProjectToPromotionEnvironment.mockReturnValue(request.promise);
		const { emitted } = renderDialog({ props: { environment: promote, to: billing } });

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Confirm' }));
		await userEvent.keyboard('{Escape}');

		expect(emitted()['update:open']).toBeUndefined();
		request.resolve({ environmentId: 'environment-billings', projectId: 'project-billing' });
		await waitFor(() => expect(emitted().done).toEqual([[billing]]));
	});

	it('closes on Cancel without a request and without a reload', async () => {
		const { emitted } = renderDialog({ props: { environment: promote, to: billing } });

		await userEvent.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));

		expect(emitted()['update:open']).toEqual([[false]]);
		expect(emitted().outdated).toBeUndefined();
		expect(api.linkProjectToPromotionEnvironment).not.toHaveBeenCalled();
	});
});
