import {
	credentialDescriptionSchema,
	UPDATE_CREDENTIAL_DESCRIPTION_TOOL_DESCRIPTION,
} from '@n8n/api-types';
import { CredentialsFinderService, EventService, loginOf, UrlService } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import type { ICredentialType } from 'n8n-workflow';
import { z } from 'zod';

import { type Call, type Operation, operation, OperationError } from '../../operation';
import { credentialRestrictions, projectFor } from '../discovery/access';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const selection = { projectId: id, type: z.string().trim().min(1).max(128) };
const target = z.strictObject({
	projectId: id,
	credentialId: id.refine((value) => value !== 'create'),
});

async function credentials() {
	const { CredentialsService } = await import('@/credentials/credentials.service.js');
	return Container.get(CredentialsService);
}

async function installedType(type: string) {
	const { CredentialTypes } = await import('@/credential-types.js');
	const types = Container.get(CredentialTypes);
	try {
		const definition = types.getByName(type);
		if (definition.name === type && !definition.hidden) return { definition, types };
	} catch {
		// Do not include loader errors in the response.
	}
	throw new OperationError('Credential type not available.');
}

const schema = operation({
	name: 'get_credential_schema',
	description:
		'Check a credential type from get_node_types in a project. Form fields are for the editor only. Never ask for secrets in chat.',
	risk: 'read',
	scope: { anyOf: ['credential:read', 'credential:create', 'credential:update'] },
	input: z.strictObject(selection),
	run: async (call, { projectId, type }) => {
		await projectFor(call, projectId, ['project:read', 'credential:read']);
		const { definition, types } = await installedType(type);
		const [restriction] = await credentialRestrictions(projectId, [type]);
		if (restriction !== null) return { projectId, type, restricted: true };
		const service = await credentials();
		const oauth = service.isOAuthCredentialType(type);
		return {
			projectId,
			type,
			displayName: definition.displayName,
			restricted: false,
			oauth,
			connectionTest:
				call.scopes.includes('credential:update') && supportsTest(definition, oauth)
					? 'test_credential'
					: 'editor',
			fields: types
				.getProperties(type)
				.filter(
					(field) => !['hidden', 'notice'].includes(field.type) && field.name !== 'oauthTokenData',
				)
				.map((field) => ({
					name: field.name,
					label: field.displayName,
					type: field.type,
					required: Boolean(field.required),
					conditional: Boolean(field.displayOptions),
				})),
		};
	},
});

function editorBase() {
	const url = new URL(Container.get(UrlService).getInstanceBaseUrl());
	if (!['http:', 'https:'].includes(url.protocol)) {
		throw new OperationError('Editor URL not available.');
	}
	return url.origin + url.pathname.replace(/\/$/, '');
}

function editor(projectId: string, credentialId: string, base = editorBase()) {
	return {
		projectId,
		credentialId,
		editorUrl: `${base}/projects/${encodeURIComponent(projectId)}/credentials/${encodeURIComponent(credentialId)}`,
	};
}

const setup =
	'Open the n8n editor. Enter the required fields or connect your OAuth account there, then save. Never send secrets in chat.';

const create = operation({
	name: 'create_credential_stub',
	description:
		'After checking list_credentials, create an empty project credential on request. Use only a public label and purpose. Give the editor link to the user to finish setup.',
	risk: 'write',
	scope: 'credential:create',
	input: z.strictObject({
		...selection,
		name: z.string().trim().min(3).max(128),
		description: credentialDescriptionSchema.optional(),
	}),
	run: async (call, input) => {
		const { projectId, type } = input;
		await projectFor(call, projectId, [
			'project:read',
			'credential:read',
			'credential:create',
			'credential:update',
		]);
		await installedType(type);
		const [restriction] = await credentialRestrictions(projectId, [type]);
		if (restriction !== null) throw new OperationError('Credential type restricted.');
		const base = editorBase();
		const service = await credentials();
		const saved = await service.createStubCredential(input, call.user);
		Container.get(EventService).emit('credentials-created', {
			user: call.user,
			credentialType: type,
			credentialId: saved.id,
			credentialName: saved.name,
			credentialDescriptionLength: saved.description?.length ?? 0,
			projectId,
			publicApi: false,
			...loginOf(call.ctx),
		});
		return { ...editor(projectId, saved.id, base), type, nextStep: setup };
	},
});

async function editable(call: Call, { projectId, credentialId }: z.output<typeof target>) {
	await projectFor(call, projectId, ['project:read', 'credential:read', 'credential:update']);
	const stored = await Container.get(CredentialsFinderService).findCredentialForUser(
		credentialId,
		call.user,
		['credential:read', 'credential:update'],
		{ excludeSeeOnlyRoles: true },
	);
	const service = await credentials();
	if (
		!stored ||
		stored.usageScope !== 'project' ||
		stored.isManaged ||
		stored.isResolvable ||
		stored.pendingAuthorizationExpiresAt ||
		(await service.findCredentialOwningProject(credentialId))?.id !== projectId
	) {
		throw new OperationError('Credential not available.');
	}
	const [restriction] = await credentialRestrictions(projectId, [stored.type]);
	if (restriction !== null) throw new OperationError('Credential type restricted.');
	return { type: stored.type, service };
}

const update = operation({
	name: 'update_credential_description',
	description: UPDATE_CREDENTIAL_DESCRIPTION_TOOL_DESCRIPTION,
	risk: 'write',
	scope: 'credential:update',
	input: target.extend({ description: credentialDescriptionSchema }),
	run: async (call, { description, ...input }) => {
		const { service } = await editable(call, input);
		await service.updateDescription(call.user, input.credentialId, description, call.ctx);
		return { ...input, updated: true };
	},
});

const connect = operation({
	name: 'connect_credential',
	description:
		'Get an editor link to rename or configure a project credential, enter secrets or connect OAuth. The user must sign in and finish the change in n8n.',
	risk: 'read',
	scope: 'credential:update',
	input: target,
	run: async (call, input) => {
		await editable(call, input);
		return { ...editor(input.projectId, input.credentialId), nextStep: setup };
	},
});

// Limit live checks to fixed HTTPS GET requests with generic authentication.
// The editor handles OAuth, token exchanges, custom code and variable destinations.
const fixedRequest = z.strictObject({
	method: z.literal('GET').optional(),
	baseURL: z.string().regex(/^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9._/@-]*)?$/),
	url: z
		.string()
		.regex(/^\/(?!\/)[a-zA-Z0-9._/@-]*$/)
		.optional(),
});

function supportsTest(definition: ICredentialType, oauth: boolean) {
	const { authenticate, test } = definition;
	return (
		!oauth &&
		!definition.extends?.length &&
		!definition.preAuthentication &&
		!definition.dynamicClientRegistration &&
		typeof authenticate === 'object' &&
		authenticate.type === 'generic' &&
		typeof test === 'object' &&
		fixedRequest.safeParse(test.request).success
	);
}

const testCredential = operation({
	name: 'test_credential',
	description:
		'With permission, run the stored project credential test by ID. This can contact the provider. For other types, give the user the editor link.',
	risk: 'write',
	scope: 'credential:update',
	input: target,
	run: async (call, input) => {
		const { type, service } = await editable(call, input);
		const { definition } = await installedType(type);
		const handoff = {
			...editor(input.projectId, input.credentialId),
			nextStep:
				'Open the editor, check the connection settings and save. Run the test there if available. Never send secrets in chat.',
		};
		if (!supportsTest(definition, service.isOAuthCredentialType(type))) {
			return { ...handoff, status: 'not_tested' };
		}
		try {
			const result = await service.testById(call.user, input.credentialId);
			return result.status === 'OK'
				? { ...input, status: 'passed' }
				: { ...handoff, status: 'failed' };
		} catch {
			throw new OperationError(
				'Could not test this credential. Check access and project restrictions.',
			);
		}
	},
});

export function credentialActions(): Operation[] {
	return [schema, create, update, connect, testCredential];
}
