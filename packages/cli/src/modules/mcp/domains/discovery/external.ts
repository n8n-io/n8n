import { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode, INodeParameters, INodeTypeDescription } from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';
import { z } from 'zod';

import { type Call, operation, OperationError } from '../../operation';

import { projectFor, restrictedNodes } from './access';
import { projectId, resolveNode } from './nodes';

const googleSheets = 'n8n-nodes-base.googleSheets';
const slack = 'n8n-nodes-base.slack';
const documentId = /^[a-zA-Z0-9_-]{2,128}$/;
const methods = {
	documentId: 'spreadSheetsSearch',
	sheetName: 'sheetsSearch',
	channelId: 'getChannels',
} as const;
const input = z.strictObject({
	projectId,
	nodeId: z.enum([googleSheets, slack]),
	version: z.number().positive().optional(),
	parameterPath: z.enum(['documentId', 'sheetName', 'channelId']),
	credentialId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),
	documentId: z.string().regex(documentId).optional(),
	filter: z
		.string()
		.trim()
		.regex(/^[\p{L}\p{N} _.-]{1,80}$/u)
		.optional(),
});
type Request = z.output<typeof input>;

function unavailable() {
	return new OperationError('Resource selection not available.');
}

async function credentialFor(call: Call, project: string, id: string) {
	const [shared] = await Container.get(CredentialsRepository).findCredentialsUsableInProject(
		project,
		[id],
	);
	if (shared?.id !== id) throw unavailable();
	const credential = await Container.get(CredentialsFinderService).findCredentialForUser(
		id,
		call.user,
		['credential:read'],
		{ excludeSeeOnlyRoles: true },
	);
	// This tool has no request-bound connection for an end-user credential.
	if (
		credential?.id !== id ||
		credential.type !== shared.type ||
		credential.isResolvable ||
		credential.isManaged
	) {
		throw unavailable();
	}
	return shared;
}

function parameters(request: Request, type: string): INodeParameters {
	if (request.nodeId === slack) {
		if (type !== 'slackApi' && type !== 'slackOAuth2Api') throw unavailable();
		return {
			authentication: type === 'slackApi' ? 'accessToken' : 'oAuth2',
			resource: 'message',
			operation: 'post',
			select: 'channel',
		};
	}
	if (type !== 'googleApi' && type !== 'googleSheetsOAuth2Api') throw unavailable();
	return {
		authentication: type === 'googleApi' ? 'serviceAccount' : 'oAuth2',
		resource: 'sheet',
		operation: 'read',
		...(request.documentId && {
			documentId: { __rl: true, mode: 'id', value: request.documentId },
		}),
	};
}

async function checkLocator(
	description: INodeTypeDescription,
	node: INode,
	type: string,
	path: Request['parameterPath'],
) {
	const { findNodeParameterProperty, getDynamicNodeParameterLookup } = await import(
		'@n8n/ai-utilities/node-catalog'
	);
	const values =
		NodeHelpers.getNodeParameters(
			description.properties,
			node.parameters,
			true,
			false,
			node,
			description,
		) ?? node.parameters;
	const property = findNodeParameterProperty(description.properties, path, (item) =>
		NodeHelpers.displayParameter(values, item, node, description),
	);
	const lookup = property && getDynamicNodeParameterLookup(property);
	if (
		!property ||
		!NodeHelpers.displayParameter(values, property, node, description) ||
		lookup?.kind !== 'resourceLocator' ||
		lookup.methodName !== methods[path] ||
		lookup.skipCredentialsCheck ||
		!description.credentials?.some(
			(slot) => slot.name === type && NodeHelpers.displayParameter(values, slot, node, description),
		)
	) {
		throw unavailable();
	}
}

function validId(path: Request['parameterPath'], value: unknown) {
	if (path === 'sheetName') {
		return (
			value === 'gid=0' || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
		);
	}
	if (typeof value !== 'string') return false;
	return path === 'channelId' ? /^[CG][A-Z0-9]{2,31}$/.test(value) : documentId.test(value);
}

export const exploreExternal = operation({
	name: 'explore_external_node_resources',
	description:
		'Use a project credential to list Google Sheets documents (documentId), tabs (sheetName with documentId), or Slack channels (channelId). Returns up to 25 names and IDs. Filter by name to narrow results.',
	direct: true,
	risk: 'read',
	scope: { editor: 'credential:connect' },
	input,
	run: async (call, request) => {
		const { nodeId, parameterPath } = request;
		if (
			!call.editorScopes?.includes('credential:connect') ||
			(nodeId === slack) !== (parameterPath === 'channelId') ||
			Boolean(request.documentId) !== (parameterPath === 'sheetName')
		) {
			throw unavailable();
		}
		// refineResourceIds in the explorer drops the project without dataTable:listProject.
		// Keep the project in the credential policy context or refuse the lookup.
		const project = await projectFor(call, request.projectId, [
			'project:read',
			'credential:connect',
			'dataTable:listProject',
		]);
		const { id, type, name } = await credentialFor(call, project, request.credentialId);
		const { node, description } = await resolveNode(nodeId, request.version);
		if (description.deprecated || description.hidden) throw unavailable();
		node.parameters = parameters(request, type);
		node.credentials = { [type]: { id, name } };
		await checkLocator(description, node, type, parameterPath);
		if ((await restrictedNodes(project, [node])).size > 0) throw unavailable();

		const { NodeResourceExplorerService } = await import(
			'@/services/node-resource-explorer.service.js'
		);
		call.signal.throwIfAborted();
		const result = await Container.get(NodeResourceExplorerService)
			.resolveParameterOptions(call.user, {
				projectId: project,
				nodeType: nodeId,
				version: node.typeVersion,
				parameterPath,
				nodeParameters: node.parameters,
				credentialId: id,
				credentialType: type,
				filter: request.filter,
			})
			.catch(() => undefined);
		if (
			!result?.ok ||
			result.kind !== 'resourceLocator' ||
			result.parameterPath !== parameterPath ||
			result.methodName !== methods[parameterPath]
		) {
			throw new OperationError('Cannot load resource options.');
		}
		const options = [];
		const filter = request.filter?.toLowerCase();
		for (const item of result.results) {
			if (!validId(parameterPath, item.value)) continue;
			if (parameterPath === 'sheetName' && filter && !item.name.toLowerCase().includes(filter)) {
				continue;
			}
			options.push({ name: item.name.slice(0, 128), value: item.value });
			if (options.length === 26) break;
		}
		return {
			options: options.slice(0, 25),
			truncated: options.length > 25 || Boolean(result.paginationToken),
		};
	},
});
