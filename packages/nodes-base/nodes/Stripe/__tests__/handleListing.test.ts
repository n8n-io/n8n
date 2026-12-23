import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';

import { handleListing } from '../helpers';

describe('handleListing', () => {
	const setup = (returnAll: boolean, pages: unknown[]) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getNodeParameter.mockImplementation((name: string) =>
			name === 'returnAll' ? returnAll : 50,
		);
		for (const page of pages) context.helpers.requestWithAuthentication.mockResolvedValueOnce(page);
		return context;
	};

	it.each([true, false])(
		'returns an empty list when Stripe finds nothing (returnAll %s)',
		async (returnAll) => {
			const context = setup(returnAll, [{ object: 'list', data: [], has_more: false }]);

			await expect(
				handleListing.call(context, 'customer', 0, { email: 'new@example.com' }),
			).resolves.toEqual([]);
		},
	);

	it('reads every page while Stripe has more', async () => {
		const context = setup(true, [
			{ data: [{ id: 'cus_1' }, { id: 'cus_2' }], has_more: true },
			{ data: [{ id: 'cus_3' }], has_more: false },
		]);

		await expect(handleListing.call(context, 'customer', 0)).resolves.toEqual([
			{ id: 'cus_1' },
			{ id: 'cus_2' },
			{ id: 'cus_3' },
		]);
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledTimes(2);
		expect(context.helpers.requestWithAuthentication).toHaveBeenNthCalledWith(
			2,
			'stripeApi',
			expect.objectContaining({ qs: { starting_after: 'cus_2' } }),
		);
	});
});
