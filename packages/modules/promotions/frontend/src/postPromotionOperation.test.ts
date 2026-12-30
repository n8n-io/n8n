import { makePublicApiRequest, ResponseError } from '@n8n/rest-api-client';

import { postPromotionOperation } from './postPromotionOperation';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	makePublicApiRequest: vi.fn(),
}));

const context = { baseUrl: '/api/v1' };

it('returns the result of an operation that stopped, so the dialog can offer to continue', async () => {
	const result = {
		status: 'source-changed',
		environmentId: 'env1',
		git: { branchName: 'main', commitSha: 'a'.repeat(40) },
	};
	vi.mocked(makePublicApiRequest).mockRejectedValue(
		new ResponseError('Nothing was applied', {
			httpStatusCode: 409,
			meta: { code: 'promotions-not-completed', result },
		}),
	);

	await expect(postPromotionOperation(context, '/apply')).resolves.toEqual(result);
});

it.each([
	['a conflict without a result', new ResponseError('Already connected', { httpStatusCode: 409 })],
	['a lost connection', new Error('Network error')],
])('rethrows %s', async (_title, error) => {
	vi.mocked(makePublicApiRequest).mockRejectedValue(error);

	await expect(postPromotionOperation(context, '/apply')).rejects.toBe(error);
});
