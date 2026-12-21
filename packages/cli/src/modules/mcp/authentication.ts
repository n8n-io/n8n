import { JwtService } from '@n8n/backend-services';
import { principalFromUser, UserRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	extractBearer,
	inboundFrom,
	inboundRequestOf,
	isUrlIssuer,
	ResourceAdmission,
	type Refused,
} from '@n8n/inbound-auth';
import { getApiKeyScopesForRole } from '@n8n/permissions';
import type { Request, Response } from 'express';

import { McpAvailability, type Caller } from './availability';
import { McpServerApiKeyService } from './mcp-api-key.service';
import { McpProtectedResource } from './mcp-protected-resource';

@Service()
export class InstanceAuthentication {
	constructor(
		private readonly resource: McpProtectedResource,
		private readonly keys: McpServerApiKeyService,
		private readonly users: UserRepository,
		private readonly jwt: JwtService,
		private readonly admission: ResourceAdmission,
		private readonly availability: McpAvailability,
	) {}

	private async deny(res: Response, refusal?: Refused): Promise<undefined> {
		const challenge = refusal ? await this.admission.challenge(refusal) : 'Bearer';
		res.setHeader('WWW-Authenticate', challenge);
		res.status(refusal?.reason === 'insufficient_scope' ? 403 : 401).end();
		return undefined;
	}

	async authenticate(
		req: Request & { ctx?: OperationContext },
		res: Response,
	): Promise<Caller | undefined> {
		if (!(await this.resource.isAvailable())) {
			res.status(404).end();
			return undefined;
		}

		const inbound = inboundFrom(this.resource, inboundRequestOf(req));
		const extracted = extractBearer(inbound);
		const admission = this.resource.oauthEnabled() ? this.admission : undefined;
		if (!extracted.ok) return await this.deny(res, admission?.refuse(inbound, extracted.reason));

		// Route by issuer only. Each verifier must check the credential independently.
		const { token } = extracted.value.credential;
		const issuer = this.jwt.decodeUnverified<{ iss?: unknown } | null>(token)?.iss;
		if (!isUrlIssuer(issuer)) {
			const key = await this.keys.authenticate(token);
			if (!key || key.user.disabled) {
				return await this.deny(res, admission?.refuse(inbound, 'invalid-kind'));
			}
			const scopes = getApiKeyScopesForRole(key.user).filter((scope) => key.scopes.includes(scope));
			if (!scopes.length) {
				return await this.deny(res, admission?.refuse(inbound, 'insufficient_scope'));
			}
			const caller = await this.availability.forRequest(req.body, {
				user: key.user,
				scopes,
				editorScopes: key.editorScopes,
			});
			req.ctx = {
				security: {
					subject: principalFromUser(key.user),
					authMethod: 'api-key',
					apiKeyScopes: caller.scopes,
				},
			};
			return caller;
		}

		if (!admission) return await this.deny(res);
		const admitted = await admission.admit(this.resource, extracted.value);
		if (!admitted.ok) return await this.deny(res, admitted);

		const { context } = admitted;
		const user = await this.users.findByIdWithRole(context.subject.id);
		if (!user || user.disabled) {
			return await this.deny(
				res,
				admission.refuse(inbound, user ? 'user-disabled' : 'unknown-subject', context),
			);
		}
		const { scopes, editorScopes } = this.resource.grantedScopes(user, context.tokenScopes);
		if (!scopes.length && !editorScopes.length) {
			return await this.deny(res, admission.refuse(inbound, 'insufficient_scope', context));
		}
		const caller = await this.availability.forRequest(req.body, { user, scopes, editorScopes });
		req.ctx = { security: { ...context, apiKeyScopes: caller.scopes } };
		return caller;
	}
}
