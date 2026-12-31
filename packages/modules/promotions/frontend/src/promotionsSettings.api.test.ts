import { makePublicApiRequest, ResponseError } from '@n8n/rest-api-client';
import { blocked } from './__tests__/bindings.fixtures';
import { applyProjectSelection, continueApplyProjectSelection } from './promotions.api';
import {
	applyPromotion,
	continueApplyPromotion,
	deleteProviderIfUnused,
	fetchPromoteCheck,
	fetchPromotionRepositories,
	fetchPromotionBranches,
	fetchPromotionApplyPackageProjects,
	linkProjectToPromotionEnvironment,
	unlinkProjectFromPromotionEnvironment,
} from './promotionsSettings.api';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	makePublicApiRequest: vi.fn(),
}));

const context = { baseUrl: '/custom/api/v2' };

it('requests repositories with the encoded provider, query, and public API base URL', async () => {
	const result = { data: [], nextCursor: 'next' };
	const query = { search: 'team', cursor: 'page', limit: 50 };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);
	expect(await fetchPromotionRepositories(context, 'provider/one', query)).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/providers/provider%2Fone/repositories',
		query,
	);
});

it('requests branches with the encoded repository path and returns the complete page', async () => {
	const result = { data: [], nextCursor: 'next' };
	const query = { search: 'release/', cursor: 'page', limit: 50 };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);
	expect(await fetchPromotionBranches(context, 'provider/one', 'team/workflows', query)).toBe(
		result,
	);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/providers/provider%2Fone/repositories/team%2Fworkflows/branches',
		query,
	);
});

it('requests the check of an instance Promote with the encoded environment', async () => {
	const result = { missingDependencies: [], warnings: [], revision: 'r1' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	expect(await fetchPromoteCheck(context, 'environment/one')).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/environments/environment%2Fone/promote/check',
	);
});

it.each([
	{ method: 'POST', change: linkProjectToPromotionEnvironment },
	{ method: 'DELETE', change: unlinkProjectFromPromotionEnvironment },
])('encodes both IDs for a $method request to the project link', async ({ method, change }) => {
	await change(context, 'environment/one', 'project/one');
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		method,
		'/promotions/environments/environment%2Fone/projects/project%2Fone',
	);
});

const selection = { workflowIds: ['wf-a', 'wf-b'] };
it.each([
	{ send: applyProjectSelection, selection, path: '/promotions/projects/id-1/apply' },
	{
		send: continueApplyProjectSelection,
		selection,
		path: '/promotions/projects/id-1/apply/continue',
	},
	{ send: applyPromotion, selection: {}, path: '/promotions/environments/id-1/apply' },
	{
		send: continueApplyPromotion,
		selection: {},
		path: '/promotions/environments/id-1/apply/continue',
	},
])('posts an Apply to $path', async ({ send, path, selection: fields }) => {
	const result = blocked();
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);
	const body = {
		...fields,
		expectedSource: { environmentId: 'env-1', branchName: 'main', commitSha: 'a'.repeat(40) },
	};
	expect(await send(context, 'id-1', body)).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(context, 'POST', path, body);
});

it('lists the package projects through the public API with an encoded ID', async () => {
	const result = { environmentId: 'environment/one', git: null, data: [] };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	expect(await fetchPromotionApplyPackageProjects(context, 'environment/one')).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/environments/environment%2Fone/apply/package-projects',
	);
});

it('treats a provider that is gone or still in use as handled', async () => {
	const failWith = (httpStatusCode: number) =>
		vi
			.mocked(makePublicApiRequest)
			.mockRejectedValueOnce(new ResponseError('refused', { httpStatusCode }));

	failWith(404);
	await expect(deleteProviderIfUnused(context, 'provider-id')).resolves.toBeUndefined();
	failWith(409);
	await expect(deleteProviderIfUnused(context, 'provider-id')).resolves.toBeUndefined();
	failWith(500);
	await expect(deleteProviderIfUnused(context, 'provider-id')).rejects.toThrow('refused');
});
