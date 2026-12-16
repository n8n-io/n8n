import { makePublicApiRequest, ResponseError } from '@n8n/rest-api-client';
import {
	continueApplyPromotion,
	deleteProviderIfUnused,
	fetchPromoteCheck,
	fetchPromotionRepositories,
	fetchPromotionBranches,
	fetchPromotionApplyPackageProjects,
	linkProjectToPromotionEnvironment,
	unlinkProjectFromPromotionEnvironment,
} from './promotionsSettings.api';
import { blocked } from './__tests__/bindings.fixtures';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	makePublicApiRequest: vi.fn(),
}));

it('requests repositories with the encoded provider, query, and public API base URL', async () => {
	const result = { data: [], nextCursor: 'next' };
	const context = { baseUrl: '/custom/api/v2' };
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
	const context = { baseUrl: '/custom/api/v2' };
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

it('uses the public API context and returns the complete result', async () => {
	const result = blocked();
	const context = { baseUrl: '/custom/api/v2' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	const body = { expectedSource: { environmentId: result.environmentId, ...result.git } };
	expect(await continueApplyPromotion(context, result.environmentId, body)).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'POST',
		'/promotions/environments/environment-id/apply/continue',
		body,
	);
});

it('requests the check of an instance Promote with the encoded environment', async () => {
	const result = { missingDependencies: [], warnings: [], revision: 'r1' };
	const context = { baseUrl: '/custom/api/v2' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	expect(await fetchPromoteCheck(context, 'environment/one')).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/environments/environment%2Fone/promote/check',
	);
});

it('links a project through the public API with encoded IDs', async () => {
	const result = { projectId: 'project/one', environmentId: 'environment/one' };
	const context = { baseUrl: '/custom/api/v2' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	expect(await linkProjectToPromotionEnvironment(context, 'environment/one', 'project/one')).toBe(
		result,
	);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'POST',
		'/promotions/environments/environment%2Fone/projects/project%2Fone',
	);
});

it('unlinks a project through the public API with encoded IDs', async () => {
	const context = { baseUrl: '/custom/api/v2' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(undefined);

	await unlinkProjectFromPromotionEnvironment(context, 'environment/one', 'project/one');

	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'DELETE',
		'/promotions/environments/environment%2Fone/projects/project%2Fone',
	);
});

it('lists the package projects through the public API with an encoded ID', async () => {
	const result = { environmentId: 'environment/one', git: null, data: [] };
	const context = { baseUrl: '/custom/api/v2' };
	vi.mocked(makePublicApiRequest).mockResolvedValue(result);

	expect(await fetchPromotionApplyPackageProjects(context, 'environment/one')).toBe(result);
	expect(makePublicApiRequest).toHaveBeenLastCalledWith(
		context,
		'GET',
		'/promotions/environments/environment%2Fone/apply/package-projects',
	);
});

it('treats a provider that is gone or still in use as handled', async () => {
	const context = { baseUrl: '/custom/api/v2' };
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
