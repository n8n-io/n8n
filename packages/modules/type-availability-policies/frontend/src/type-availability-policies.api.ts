import type {
	AvailableCredentialTypesResponse,
	AvailableTypesResponse,
	CredentialTransferPreview,
	CredentialTypePolicyEffectivePublicDto,
	CredentialTypeUsageResponse,
	DeleteProjectPolicyQueryDto,
	FolderTransferPreview,
	InstanceTypeAccessResponse,
	InstanceTypeAccessWriteResult,
	NodeTypeUsageResponse,
	PolicyEffectivePublicDto,
	PolicyEffectiveWriteResultPublicDto,
	ProjectPoliciesResponse,
	ProjectPolicySummary,
	ProjectTypeAccessResponse,
	ProjectTypeAccessWriteResult,
	SetInstanceTypeAccessDto,
	SetProjectTypeAccessDto,
	SubWorkflowPolicyCheckResponse,
	TypeProjectAccessResponse,
	TypeProjectPoliciesResponse,
	WorkflowTransferPreview,
} from '@n8n/api-types';
import { get, makeRestApiRequest } from '@n8n/rest-api-client';
import { isRecord } from '@n8n/utils/is-record';
import { retry } from '@n8n/utils/retry';
import type { Themed } from 'n8n-workflow';
import type { IRestApiContext } from '@n8n/rest-api-client';

import type { RestrictedTypeKind } from './type-availability-policies.constants';

type InstancePolicyByKind = {
	node: PolicyEffectivePublicDto;
	credential: CredentialTypePolicyEffectivePublicDto;
};

/** The composed instance policy of one kind. `version` is what a save sends back. */
export type InstancePolicy<K extends RestrictedTypeKind> = InstancePolicyByKind[K];

/** Rules that saved but deserve a second look. Both kinds return the same shape. */
export type PolicyRuleWarnings = PolicyEffectiveWriteResultPublicDto['warnings'];

export type InstancePolicyWriteResult<K extends RestrictedTypeKind> = InstancePolicy<K> & {
	warnings: PolicyRuleWarnings;
};

const INSTANCE_POLICY_ENDPOINT = {
	node: '/node-type-policies/instance',
	credential: '/credential-type-policies/instance',
} as const satisfies Record<RestrictedTypeKind, string>;

export async function fetchInstancePolicy<K extends RestrictedTypeKind>(
	context: IRestApiContext,
	kind: K,
): Promise<InstancePolicy<K>> {
	return await makeRestApiRequest(context, 'GET', INSTANCE_POLICY_ENDPOINT[kind]);
}

/**
 * Gives each type in `changes` its access in one write, so either all of them change or none
 * does. The server places the rules. Returns the access of the types under the saved version, in
 * the shape of `fetchInstanceAccess` with the same `query`. Fails with 409 when `version` is not
 * the current version of the policy.
 */
export async function setInstanceTypeAccess<K extends RestrictedTypeKind>(
	context: IRestApiContext,
	kind: K,
	body: SetInstanceTypeAccessDto,
	query?: { includeUninstalledCommunityTypes?: boolean },
): Promise<InstancePolicyWriteResult<K> & InstanceTypeAccessWriteResult> {
	const search = query?.includeUninstalledCommunityTypes
		? '?includeUninstalledCommunityTypes=true'
		: '';
	return await makeRestApiRequest(
		context,
		'PATCH',
		`${INSTANCE_POLICY_ENDPOINT[kind]}/access${search}`,
		body,
	);
}

export async function fetchInstanceAccess(
	context: IRestApiContext,
	kind: RestrictedTypeKind,
	query?: { includeUninstalledCommunityTypes?: boolean },
): Promise<InstanceTypeAccessResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${INSTANCE_POLICY_ENDPOINT[kind]}/access`,
		query,
	);
}

const PROJECT_POLICY_ENDPOINT = {
	node: 'node-type-policies',
	credential: 'credential-type-policies',
} as const satisfies Record<RestrictedTypeKind, string>;

const projectPolicyEndpoint = (kind: RestrictedTypeKind, projectId: string) =>
	`/projects/${projectId}/${PROJECT_POLICY_ENDPOINT[kind]}/project`;

/** The usage of the types of one kind in one team project. It has the shape of the instance usage. */
export async function fetchProjectTypeUsage(
	context: IRestApiContext,
	kind: RestrictedTypeKind,
	projectId: string,
): Promise<CredentialTypeUsageResponse | NodeTypeUsageResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${projectId}/${PROJECT_POLICY_ENDPOINT[kind]}/usage`,
	);
}

export async function fetchProjectAccess(
	context: IRestApiContext,
	kind: RestrictedTypeKind,
	projectId: string,
): Promise<ProjectTypeAccessResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${projectPolicyEndpoint(kind, projectId)}/access`,
	);
}

/**
 * Gives each type in `body.changes` its access in the project, in one write. `inherit` removes the
 * rule of the project. Returns the access of the types under the saved version, in the shape of
 * `fetchProjectAccess`. Fails with 409 when `body.version` is not the current version of the
 * project policy.
 */
export async function setProjectTypeAccess<K extends RestrictedTypeKind>(
	context: IRestApiContext,
	kind: K,
	projectId: string,
	body: SetProjectTypeAccessDto,
): Promise<InstancePolicyWriteResult<K> & ProjectTypeAccessWriteResult> {
	return await makeRestApiRequest(
		context,
		'PATCH',
		`${projectPolicyEndpoint(kind, projectId)}/access`,
		body,
	);
}

/** The access of one type in every team project. Fails with 404 for a type the instance does not know. */
export async function fetchTypeProjectAccess(
	context: IRestApiContext,
	kind: RestrictedTypeKind,
	name: string,
): Promise<TypeProjectAccessResponse> {
	return await makeRestApiRequest(context, 'GET', `/${kind}-type-policies/project-access`, {
		name,
	});
}

export async function fetchProjectPolicies(
	context: IRestApiContext,
): Promise<ProjectPoliciesResponse> {
	return await makeRestApiRequest(context, 'GET', '/project-policies');
}

/** Fails with 409 when the project already has a policy for both kinds. */
export async function createProjectPolicy(
	context: IRestApiContext,
	projectId: string,
): Promise<ProjectPolicySummary> {
	return await makeRestApiRequest(context, 'POST', '/project-policies', { projectId });
}

/** The composed policy of one kind in a project. A read returns the warnings that a save returns. */
export type ProjectPolicy<K extends RestrictedTypeKind> = InstancePolicyWriteResult<K>;

export type ProjectPolicyByKind = { [K in RestrictedTypeKind]: ProjectPolicy<K> };

/** The policy of one team project. */
export async function fetchProjectPolicy<K extends RestrictedTypeKind>(
	context: IRestApiContext,
	projectId: string,
	kind: K,
): Promise<ProjectPolicy<K>> {
	return await makeRestApiRequest(context, 'GET', projectPolicyEndpoint(kind, projectId));
}

/** A project policy always covers both kinds, so a page reads them together. */
export async function fetchProjectPolicyByKind(
	context: IRestApiContext,
	projectId: string,
): Promise<ProjectPolicyByKind> {
	const [node, credential] = await Promise.all([
		fetchProjectPolicy(context, projectId, 'node'),
		fetchProjectPolicy(context, projectId, 'credential'),
	]);
	return { node, credential };
}

/**
 * Fails with 409 when either kind changed since `versions` was read, and with 404 when the
 * project has no policy.
 */
export async function deleteProjectPolicy(
	context: IRestApiContext,
	projectId: string,
	versions: DeleteProjectPolicyQueryDto,
): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', `/project-policies/${projectId}`, versions);
}

export async function fetchCredentialTypeUsage(
	context: IRestApiContext,
): Promise<CredentialTypeUsageResponse> {
	return await makeRestApiRequest(context, 'GET', '/credential-type-policies/usage');
}

export async function fetchNodeTypeUsage(context: IRestApiContext): Promise<NodeTypeUsageResponse> {
	return await makeRestApiRequest(context, 'GET', '/node-type-policies/usage');
}

/** For each type of one kind, the team projects whose own policy restricts it or opts in to it. */
export async function fetchTypeProjectPolicies(
	context: IRestApiContext,
	kind: RestrictedTypeKind,
): Promise<TypeProjectPoliciesResponse> {
	return await makeRestApiRequest(context, 'GET', `/${PROJECT_POLICY_ENDPOINT[kind]}/projects`);
}

export type CredentialTypeSummary = {
	displayName: string;
	icon?: Themed<string>;
	iconUrl?: Themed<string>;
	iconColor?: string;
	extends?: string[];
};

function toThemed(value: unknown): Themed<string> | undefined {
	if (typeof value === 'string') return value;
	if (isRecord(value) && typeof value.light === 'string' && typeof value.dark === 'string') {
		return { light: value.light, dark: value.dark };
	}
	return undefined;
}

/**
 * Reads the summaries of one kind once for each base URL. A type that a later package install adds
 * shows its name until the page reloads. A failed or empty read tries again on the next call.
 */
function readOncePerBaseUrl<T>(
	read: (baseUrl: string) => Promise<Map<string, T>>,
): (baseUrl: string) => Promise<Map<string, T>> {
	const byBaseUrl = new Map<string, Promise<Map<string, T>>>();
	return async (baseUrl) => {
		let summaries = byBaseUrl.get(baseUrl);
		if (!summaries) {
			summaries = read(baseUrl);
			byBaseUrl.set(baseUrl, summaries);
			void summaries.then(
				(result) => {
					if (result.size === 0) byBaseUrl.delete(baseUrl);
				},
				() => byBaseUrl.delete(baseUrl),
			);
		}
		return await summaries;
	};
}

/**
 * Reads a static type file that the editor also loads. The server frees the type descriptions from
 * memory after startup, so this file is the only place that still has them.
 */
async function readTypesFile(baseUrl: string, file: string): Promise<unknown[]> {
	let types: unknown;
	// Right after startup the server can still be writing the file, as the editor's own read allows.
	await retry(
		async () => {
			types = await get(baseUrl, file);
			return Array.isArray(types);
		},
		500,
		5,
	);
	return Array.isArray(types) ? types : [];
}

async function readCredentialTypeSummaries(
	baseUrl: string,
): Promise<Map<string, CredentialTypeSummary>> {
	const types = await readTypesFile(baseUrl, 'types/credentials.json');

	return new Map(
		types.flatMap((type: unknown) => {
			if (
				!isRecord(type) ||
				typeof type.name !== 'string' ||
				typeof type.displayName !== 'string'
			) {
				return [];
			}
			const summary: CredentialTypeSummary = {
				displayName: type.displayName,
				icon: toThemed(type.icon),
				iconUrl: toThemed(type.iconUrl),
				iconColor: typeof type.iconColor === 'string' ? type.iconColor : undefined,
				extends: Array.isArray(type.extends)
					? type.extends.filter((parent): parent is string => typeof parent === 'string')
					: undefined,
			};
			return [[type.name, summary] as const];
		}),
	);
}

export const fetchCredentialTypeSummaries = readOncePerBaseUrl(readCredentialTypeSummaries);

export type NodeTypeSummary = {
	displayName: string;
	hidden: boolean;
	icon?: Themed<string>;
	iconUrl?: Themed<string>;
	iconColor?: string;
};

/** The highest version of a node type description, which can list several. */
export function latestVersion(version: unknown): number {
	if (typeof version === 'number') return version;
	if (!Array.isArray(version)) return 0;
	return Math.max(0, ...version.filter((value): value is number => typeof value === 'number'));
}

async function readNodeTypeSummaries(baseUrl: string): Promise<Map<string, NodeTypeSummary>> {
	const types = await readTypesFile(baseUrl, 'types/nodes.json');

	const latest = new Map<string, { version: number; summary: NodeTypeSummary }>();
	for (const type of types) {
		if (!isRecord(type) || typeof type.name !== 'string' || typeof type.displayName !== 'string') {
			continue;
		}
		const version = latestVersion(type.version);
		const current = latest.get(type.name);
		if (current && current.version >= version) continue;

		latest.set(type.name, {
			version,
			summary: {
				displayName: type.displayName,
				hidden: type.hidden === true,
				icon: toThemed(type.icon),
				iconUrl: toThemed(type.iconUrl),
				iconColor: typeof type.iconColor === 'string' ? type.iconColor : undefined,
			},
		});
	}

	return new Map([...latest].map(([name, { summary }]) => [name, summary]));
}

export const fetchNodeTypeSummaries = readOncePerBaseUrl(readNodeTypeSummaries);

export async function fetchAvailableTypes(
	context: IRestApiContext,
	projectId: string,
): Promise<AvailableTypesResponse> {
	return await makeRestApiRequest(context, 'GET', `/projects/${projectId}/available-types`);
}

export async function fetchAvailableCredentialTypes(
	context: IRestApiContext,
	projectId: string,
): Promise<AvailableCredentialTypesResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${projectId}/available-credential-types`,
	);
}

/** The node types of the workflow's home project. */
export async function fetchWorkflowAvailableTypes(
	context: IRestApiContext,
	workflowId: string,
): Promise<AvailableTypesResponse> {
	return await makeRestApiRequest(context, 'GET', `/workflows/${workflowId}/available-types`);
}

/** The credential types of the workflow's home project. */
export async function fetchWorkflowAvailableCredentialTypes(
	context: IRestApiContext,
	workflowId: string,
): Promise<AvailableCredentialTypesResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/workflows/${workflowId}/available-credential-types`,
	);
}

export async function fetchSubWorkflowPolicyCheck(
	context: IRestApiContext,
	parentWorkflowId: string,
	subWorkflowId: string,
): Promise<SubWorkflowPolicyCheckResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/workflows/${parentWorkflowId}/sub-workflows/${subWorkflowId}/policy-check`,
	);
}

export async function fetchWorkflowTransferPreview(
	context: IRestApiContext,
	workflowId: string,
	destinationProjectId: string,
): Promise<WorkflowTransferPreview> {
	return await makeRestApiRequest(context, 'GET', `/workflows/${workflowId}/transfer-preview`, {
		destinationProjectId,
	});
}

export async function fetchFolderTransferPreview(
	context: IRestApiContext,
	projectId: string,
	folderId: string,
	destinationProjectId: string,
): Promise<FolderTransferPreview> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${projectId}/folders/${folderId}/transfer-preview`,
		{ destinationProjectId },
	);
}

export async function fetchCredentialTransferPreview(
	context: IRestApiContext,
	credentialId: string,
	destinationProjectId: string,
): Promise<CredentialTransferPreview> {
	return await makeRestApiRequest(context, 'GET', `/credentials/${credentialId}/transfer-preview`, {
		destinationProjectId,
	});
}
