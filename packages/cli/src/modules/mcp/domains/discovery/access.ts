import { CredentialRestrictionsProviderProxy } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import type { INode } from 'n8n-workflow';

import { type Call, OperationError } from '../../operation';

import { hasCheckErrors, PolicyEnforcementService } from '@/policy/policy-enforcement.service';

export async function projectFor(
	{ user, ctx }: Call,
	projectId?: string,
	scopes: Scope[] = ['project:read'],
) {
	const { ProjectService } = await import('@/services/project.service.ee.js');
	const projects = Container.get(ProjectService);
	const id = projectId ?? (await projects.getPersonalProject(user))?.id;
	if (!id || !(await projects.getProjectWithScope(user, id, scopes, ctx))) {
		throw new OperationError('Project not available.');
	}
	return id;
}

export function draftNode(type: string, version: number): INode {
	return { id: type, name: type, type, typeVersion: version, position: [0, 0], parameters: {} };
}

/** Check the types as additions to a new workflow. Do not return policy internals. */
export async function restrictedNodes(projectId: string, nodes: INode[]) {
	const decision = await Container.get(PolicyEnforcementService).evaluateWorkflowSave({
		workflow: { id: null, name: 'Node picker', nodes },
		storedWorkflow: null,
		projectId,
	});
	if (hasCheckErrors(decision)) throw new OperationError('Cannot check node restrictions.');
	return new Set(decision.violations.map(({ subject }) => subject));
}

export async function credentialRestrictions(projectId: string, types: string[]) {
	return await Container.get(CredentialRestrictionsProviderProxy).findRestrictions(
		types.map((type) => ({ type, projectId })),
	);
}
