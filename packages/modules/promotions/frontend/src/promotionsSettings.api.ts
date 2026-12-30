import type {
	ApplyPackageDto,
	ApplyPackageResultDto,
	ContinueApplyPackageDto,
	CreatePromotionEnvironmentDto,
	CreatePromotionProviderDto,
	ListPromotionEnvironmentsQueryDto,
	ListPromotionRepositoriesQueryDto,
	ListPromotionBranchesQueryDto,
	PromotionCheckoutPublicDto,
	PromotionEnvironmentProjectPublicDto,
	PromotionEnvironmentPublicDto,
	PromotionEnvironmentWarningsPublicDto,
	PromotionEnvironmentSummary,
	PromotionMissingProjectListPublicDto,
	PromotionApplyPackageProjectListPublicDto,
	PromotePackageDto,
	PromotePackageResultDto,
	PromotionPromoteCheck,
	PromotionProviderCreatedPublicDto,
	PromotionProviderPublicDto,
	PromotionRepositoryListPublicDto,
	PromotionBranchListPublicDto,
	UpdatePromotionEnvironmentDto,
	UpdatePromotionProviderDto,
} from '@n8n/api-types';
import type { PublicApiContext } from '@n8n/rest-api-client';
import { makePublicApiRequest, ResponseError } from '@n8n/rest-api-client';

import { postPromotionOperation } from './postPromotionOperation';

export type PromotionProvider = PromotionProviderPublicDto;
export type PromotionEnvironment = PromotionEnvironmentPublicDto;
export type { PromotionEnvironmentSummary };
export type PromotionEnvironmentProject = PromotionEnvironmentSummary['projects'][number];

const promotionsApiRoot = '/promotions';

export const fetchPromotionRepositories = async (
	context: PublicApiContext,
	providerId: string,
	query: Partial<ListPromotionRepositoriesQueryDto> = {},
): Promise<PromotionRepositoryListPublicDto> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/providers/${encodeURIComponent(providerId)}/repositories`,
		query,
	);

export const fetchPromotionBranches = async (
	context: PublicApiContext,
	providerId: string,
	repositoryId: string,
	query: Partial<ListPromotionBranchesQueryDto> = {},
): Promise<PromotionBranchListPublicDto> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/providers/${encodeURIComponent(providerId)}/repositories/${encodeURIComponent(repositoryId)}/branches`,
		query,
	);

async function fetchAllPages<T>(
	fetchPage: (cursor?: string) => Promise<{ data: T[]; nextCursor: string | null }>,
): Promise<T[]> {
	const items: T[] = [];
	let cursor: string | undefined;

	do {
		const page = await fetchPage(cursor);
		items.push(...page.data);
		cursor = page.nextCursor ?? undefined;
	} while (cursor);

	return items;
}

export const fetchPromotionProvider = async (
	context: PublicApiContext,
	id: string,
): Promise<PromotionProvider> =>
	await makePublicApiRequest(context, 'GET', `${promotionsApiRoot}/providers/${id}`);

export const createPromotionProvider = async (
	context: PublicApiContext,
	payload: CreatePromotionProviderDto,
): Promise<PromotionProviderCreatedPublicDto> =>
	await makePublicApiRequest(context, 'POST', `${promotionsApiRoot}/providers`, payload);

export const updatePromotionProvider = async (
	context: PublicApiContext,
	id: string,
	payload: UpdatePromotionProviderDto,
): Promise<PromotionProvider> =>
	await makePublicApiRequest(context, 'PUT', `${promotionsApiRoot}/providers/${id}`, payload);

const deletePromotionProvider = async (context: PublicApiContext, id: string): Promise<void> => {
	await makePublicApiRequest(context, 'DELETE', `${promotionsApiRoot}/providers/${id}`);
};

/** The API refuses to delete a provider that an environment still uses, in any scope. */
export const deleteProviderIfUnused = async (context: PublicApiContext, id: string) => {
	try {
		await deletePromotionProvider(context, id);
	} catch (error) {
		if (
			error instanceof ResponseError &&
			(error.httpStatusCode === 404 || error.httpStatusCode === 409)
		)
			return;
		throw error;
	}
};

export const fetchPromotionEnvironments = async (
	context: PublicApiContext,
	filter: Omit<ListPromotionEnvironmentsQueryDto, 'limit' | 'cursor'> = {},
): Promise<PromotionEnvironmentSummary[]> =>
	await fetchAllPages(
		async (cursor) =>
			await makePublicApiRequest(context, 'GET', `${promotionsApiRoot}/environments`, {
				...filter,
				cursor,
			}),
	);

/** Fetches live checkout state with the stored environment fields. */
export const fetchPromotionEnvironment = async (
	context: PublicApiContext,
	id: string,
): Promise<PromotionEnvironment> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/environments/${encodeURIComponent(id)}`,
	);

/** Projects in the Apply package whose IDs do not exist on this instance. */
export const fetchMissingPromotionProjects = async (
	context: PublicApiContext,
	environmentId: string,
): Promise<PromotionMissingProjectListPublicDto> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/environments/${encodeURIComponent(environmentId)}/missing-projects`,
	);

export const fetchPromotionApplyPackageProjects = async (
	context: PublicApiContext,
	environmentId: string,
): Promise<PromotionApplyPackageProjectListPublicDto> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/environments/${encodeURIComponent(environmentId)}/apply/package-projects`,
	);

export const createPromotionEnvironment = async (
	context: PublicApiContext,
	payload: CreatePromotionEnvironmentDto,
): Promise<PromotionEnvironment> =>
	await makePublicApiRequest(context, 'POST', `${promotionsApiRoot}/environments`, payload);

export const updatePromotionEnvironment = async (
	context: PublicApiContext,
	id: string,
	payload: UpdatePromotionEnvironmentDto,
): Promise<PromotionEnvironment> =>
	await makePublicApiRequest(context, 'PUT', `${promotionsApiRoot}/environments/${id}`, payload);

export const deletePromotionEnvironment = async (
	context: PublicApiContext,
	id: string,
): Promise<PromotionEnvironmentWarningsPublicDto> =>
	await makePublicApiRequest(context, 'DELETE', `${promotionsApiRoot}/environments/${id}`);

/** For a Promote environment, the server first removes the project from the instance Promote environment. */
export const linkProjectToPromotionEnvironment = async (
	context: PublicApiContext,
	environmentId: string,
	projectId: string,
): Promise<PromotionEnvironmentProjectPublicDto> =>
	await makePublicApiRequest(
		context,
		'POST',
		`${promotionsApiRoot}/environments/${encodeURIComponent(environmentId)}/projects/${encodeURIComponent(projectId)}`,
	);

export const unlinkProjectFromPromotionEnvironment = async (
	context: PublicApiContext,
	environmentId: string,
	projectId: string,
): Promise<PromotionEnvironmentWarningsPublicDto> =>
	await makePublicApiRequest(
		context,
		'DELETE',
		`${promotionsApiRoot}/environments/${encodeURIComponent(environmentId)}/projects/${encodeURIComponent(projectId)}`,
	);

/** Connects the environment on the instance. For Git, this clones its branch. Safe to repeat. */
export const connectPromotionCheckout = async (
	context: PublicApiContext,
	environmentId: string,
): Promise<PromotionCheckoutPublicDto> =>
	await makePublicApiRequest(
		context,
		'POST',
		`${promotionsApiRoot}/environments/${environmentId}/connect`,
	);

/** What an instance Promote leaves out. The instance Promote has no preview that lists it. */
export const fetchPromoteCheck = async (
	context: PublicApiContext,
	environmentId: string,
): Promise<PromotionPromoteCheck> =>
	await makePublicApiRequest(
		context,
		'GET',
		`${promotionsApiRoot}/environments/${encodeURIComponent(environmentId)}/promote/check`,
	);

/** Promotes the whole instance through its instance Promote environment. */
export const promotePackage = async (
	context: PublicApiContext,
	environmentId: string,
	payload: PromotePackageDto,
): Promise<PromotePackageResultDto> =>
	await postPromotionOperation(
		context,
		`${promotionsApiRoot}/environments/${environmentId}/promote`,
		payload,
	);

export const applyPromotion = async (
	context: PublicApiContext,
	environmentId: string,
	payload?: ApplyPackageDto,
): Promise<ApplyPackageResultDto> =>
	await postPromotionOperation(
		context,
		`${promotionsApiRoot}/environments/${environmentId}/apply`,
		payload,
	);

/** Resumes an apply that paused on unresolved bindings, once they are created. */
export const continueApplyPromotion = async (
	context: PublicApiContext,
	environmentId: string,
	payload: ContinueApplyPackageDto,
): Promise<ApplyPackageResultDto> =>
	await postPromotionOperation(
		context,
		`${promotionsApiRoot}/environments/${environmentId}/apply/continue`,
		payload,
	);
