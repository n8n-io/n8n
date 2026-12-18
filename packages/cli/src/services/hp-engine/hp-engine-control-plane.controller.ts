import { timingSafeEqual } from 'node:crypto';

import { Logger } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import {
	CredentialsRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Post, RestController } from '@n8n/decorators';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { In } from '@n8n/typeorm';
import type { Request, Response } from 'express';
import { Credentials } from 'n8n-core';
import type { ICredentialDataDecryptedObject, IWorkflowBase } from 'n8n-workflow';

import { CredentialsHelper } from '@/credentials-helper';
import { getOAuth2TokenRevision, OauthService } from '@/oauth/oauth.service';
import { getBase } from '@/workflow-execute-additional-data';

import { HpEngineDispatcher } from './hp-engine-dispatcher.service';
import type { HpRoutingExplanation } from './hp-engine.types';

/** How long `wfrt-rs` may cache a resolved credential before asking again. */
const CREDENTIAL_TTL_SECONDS = 60;

/** Refresh an OAuth2 token this long before it expires, so a run never starts with a dead one. */
const OAUTH2_REFRESH_MARGIN_MS = 5 * 60 * 1000;

type CredentialEntity = NonNullable<Awaited<ReturnType<CredentialsRepository['findOneBy']>>>;

/** The OAuth2 token state `wfrt-rs` reads (`oauth2` in the resolve answer), without the refresh token. */
function oauth2State(data: ICredentialDataDecryptedObject) {
	const token = data.oauthTokenData;
	if (!token || typeof token !== 'object') return undefined;
	const record = token as Record<string, unknown>;
	const accessToken = record.access_token;
	if (typeof accessToken !== 'string' || !accessToken) return undefined;
	const expiresAtMs = Number(record.n8n_expires_at);
	return {
		accessToken,
		tokenType: typeof record.token_type === 'string' ? record.token_type : 'Bearer',
		...(Number.isFinite(expiresAtMs) && expiresAtMs > 0 ? { expiresAtMs } : {}),
	};
}

function tokensMatch(given: string, expected: string): boolean {
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Control Plane endpoint that `wfrt-rs` calls (`--cp-url`) to resolve node credentials,
 * so the engine never holds n8n secrets in its own configuration.
 *
 * Serves `POST /rest/hp-engine/internal/credentials/resolve`. The engine authenticates
 * with `N8N_HP_ENGINE_CONTROL_PLANE_TOKEN` as a bearer token. It serves:
 * - the credential named by `N8N_HP_ENGINE_N8N_API_CREDENTIAL_ID` (data table nodes), and
 * - any credential a saved, non-archived workflow references whose project may use it
 *   (shared with that project, or global), the same rule n8n applies when it runs the
 *   workflow itself. Credentials no workflow uses stay out of the engine's reach.
 */
@RestController('/hp-engine')
export class HpEngineControlPlaneController {
	constructor(
		private readonly logger: Logger,
		private readonly engineConfig: EngineConfig,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly dispatcher: HpEngineDispatcher,
		private readonly oauthService: OauthService,
		private readonly credentialsHelper: CredentialsHelper,
	) {}

	/** Whether a saved workflow references the credential and its project may use it. */
	private async isUsedByAWorkflow(credentialId: string, isGlobal: boolean): Promise<boolean> {
		const workflows = await this.workflowRepository
			.createQueryBuilder('workflow')
			.select(['workflow.id'])
			.where('workflow.nodes LIKE :pattern', { pattern: `%"${credentialId}"%` })
			.andWhere('workflow.isArchived = :archived', { archived: false })
			.getMany();
		if (workflows.length === 0) return false;
		if (isGlobal) return true;
		const shares = await this.sharedWorkflowRepository.find({
			select: ['projectId'],
			where: { workflowId: In(workflows.map((w) => w.id)) },
		});
		if (shares.length === 0) return false;
		const access = await this.sharedCredentialsRepository.findOne({
			select: ['credentialsId'],
			where: { credentialsId: credentialId, projectId: In(shares.map((s) => s.projectId)) },
		});
		return access !== null;
	}

	/**
	 * Tells the editor whether the workflow on the canvas would run on the HP Engine, and
	 * which nodes keep it on n8n. Takes the unsaved canvas state, so the answer follows edits.
	 * Reads nothing from the database: any signed-in user may ask.
	 */
	@Post('/compatibility')
	async compatibility(req: Request): Promise<HpRoutingExplanation> {
		const body = (req.body ?? {}) as Record<string, unknown>;
		if (!Array.isArray(body.nodes) || typeof body.connections !== 'object' || !body.connections) {
			throw new BadRequestError('nodes and connections are required');
		}
		const workflowData = {
			id: typeof body.id === 'string' && body.id ? body.id : 'canvas',
			name: typeof body.name === 'string' ? body.name : 'canvas',
			nodes: body.nodes,
			connections: body.connections,
			settings: typeof body.settings === 'object' && body.settings ? body.settings : {},
		} as unknown as IWorkflowBase;
		return await this.dispatcher.explainRouting(workflowData);
	}

	@Post('/internal/credentials/resolve', { skipAuth: true })
	async resolveCredential(req: Request, res: Response) {
		const resolved = await this.authorizeCredentialRequest(req, res);
		if (!resolved) return;
		const { tenantId, entity } = resolved;

		let data = await this.decrypt(entity);
		const oauth2 = oauth2State(data);
		// n8n owns OAuth2 tokens: refresh one that is about to expire before handing it out.
		if (
			oauth2?.expiresAtMs !== undefined &&
			oauth2.expiresAtMs - Date.now() < OAUTH2_REFRESH_MARGIN_MS
		) {
			data = (await this.refreshOAuth2(entity, data, oauth2.accessToken)) ?? data;
		}
		await this.sendCredential(res, tenantId, entity, data);
	}

	/**
	 * `wfrt-rs` calls this when a token it holds has expired or was rejected. Refreshes the
	 * stored token unless another caller already replaced the one the engine names as stale.
	 */
	@Post('/internal/credentials/oauth2/refresh', { skipAuth: true })
	async refreshOAuth2Credential(req: Request, res: Response) {
		const resolved = await this.authorizeCredentialRequest(req, res);
		if (!resolved) return;
		const { tenantId, entity, body } = resolved;

		const data = await this.decrypt(entity);
		const current = oauth2State(data);
		if (!current) throw new BadRequestError('Credential has no OAuth2 token');
		const stale =
			typeof body.staleAccessToken === 'string' && body.staleAccessToken
				? body.staleAccessToken
				: current.accessToken;
		const refreshed = await this.refreshOAuth2(entity, data, stale);
		if (!refreshed) {
			res.status(502).json({ message: 'Could not refresh the OAuth2 token' });
			return;
		}
		await this.sendCredential(res, tenantId, entity, refreshed);
	}

	/** Checks the engine token, tenant and credential access. Sends the error itself when it returns undefined. */
	private async authorizeCredentialRequest(req: Request, res: Response) {
		const expectedToken = this.engineConfig.hpEngineControlPlaneToken;
		const allowedId = this.engineConfig.hpEngineN8nApiCredentialId;
		if (!expectedToken) throw new NotFoundError('Not found');

		const header = req.headers.authorization ?? '';
		const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
		if (!given || !tokensMatch(given, expectedToken)) {
			res.status(401).json({ message: 'Unauthorized' });
			return undefined;
		}

		const body = (req.body ?? {}) as Record<string, unknown>;
		const tenantId = typeof body.tenantId === 'string' ? body.tenantId : '';
		const credentialId = typeof body.credentialId === 'string' ? body.credentialId : '';
		const credentialType = typeof body.credentialType === 'string' ? body.credentialType : '';
		if (!tenantId || !credentialId)
			throw new BadRequestError('tenantId and credentialId are required');

		const expectedTenant = this.engineConfig.hpEngineTenantId || 'default';
		if (tenantId !== expectedTenant) throw new ForbiddenError('Unknown tenant');

		// Credential ids are short alphanumeric strings; anything else never names one.
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(credentialId)) {
			throw new BadRequestError('Invalid credentialId');
		}

		const entity = await this.credentialsRepository.findOne({
			where: { id: credentialId },
			relations: { shared: true },
		});
		if (!entity) throw new NotFoundError('Credential not found');
		if (
			(!allowedId || credentialId !== allowedId) &&
			!(await this.isUsedByAWorkflow(credentialId, entity.isGlobal))
		) {
			this.logger.warn('HP engine asked for a credential it may not use', { credentialId });
			throw new ForbiddenError('Credential is not available to the HP engine');
		}
		if (credentialType && credentialType !== entity.type) {
			throw new ForbiddenError('Credential type does not match');
		}

		// Same guard as CredentialsHelper: only credentials usable in workflows.
		if (entity.usageScope !== 'project') {
			throw new ForbiddenError('This credential cannot be used in workflows');
		}
		return { tenantId, entity, body };
	}

	private async decrypt(entity: CredentialEntity): Promise<ICredentialDataDecryptedObject> {
		return await new Credentials(
			{ id: entity.id, name: entity.name },
			entity.type,
			entity.data,
		).getData();
	}

	/**
	 * Refreshes the stored OAuth2 token through n8n's own refresh path, which saves the new
	 * token and skips the refresh when another caller already replaced `staleAccessToken`.
	 * Returns the credential data with the current token, or undefined when the refresh failed.
	 */
	private async refreshOAuth2(
		entity: CredentialEntity,
		data: ICredentialDataDecryptedObject,
		staleAccessToken: string,
	): Promise<ICredentialDataDecryptedObject | undefined> {
		// Someone already replaced the token the engine holds: hand out the current one.
		if (oauth2State(data)?.accessToken !== staleAccessToken) return data;
		const projectId =
			(entity.shared ?? []).find((s) => s.role === 'credential:owner')?.projectId ??
			entity.shared?.[0]?.projectId;
		if (!projectId) return undefined;
		try {
			// The stored token's full revision (token and expiry), so n8n refreshes it instead of
			// treating it as already replaced by another caller.
			const result = await this.oauthService.refreshOAuth2CredentialById(
				entity.id,
				projectId,
				getOAuth2TokenRevision(data.oauthTokenData),
			);
			if (!result) return undefined;
		} catch (error) {
			this.logger.warn('Could not refresh an OAuth2 token for the HP engine', {
				credentialId: entity.id,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
		const fresh = await this.credentialsRepository.findOneBy({ id: entity.id });
		return fresh ? await this.decrypt(fresh) : undefined;
	}

	/**
	 * The credential as a node sees it: the type's defaults (such as an MCP server URL the
	 * type fixes in a hidden field) and the instance's overwrites applied to the stored data.
	 */
	private async withDefaults(
		entity: CredentialEntity,
		data: ICredentialDataDecryptedObject,
	): Promise<ICredentialDataDecryptedObject> {
		const projectId =
			(entity.shared ?? []).find((s) => s.role === 'credential:owner')?.projectId ??
			entity.shared?.[0]?.projectId;
		const additionalData = await getBase({ projectId });
		return await this.credentialsHelper.applyDefaultsAndOverwrites(
			additionalData,
			data,
			entity.type,
			'internal',
		);
	}

	private async sendCredential(
		res: Response,
		tenantId: string,
		entity: CredentialEntity,
		storedData: ICredentialDataDecryptedObject,
	) {
		const data = await this.withDefaults(entity, storedData);
		const oauth2 = oauth2State(data);
		// Let the engine come back before the token expires, but never later than the usual TTL.
		const ttlSeconds =
			oauth2?.expiresAtMs !== undefined
				? Math.max(
						1,
						Math.min(
							CREDENTIAL_TTL_SECONDS,
							Math.floor((oauth2.expiresAtMs - Date.now() - OAUTH2_REFRESH_MARGIN_MS) / 1000),
						),
					)
				: CREDENTIAL_TTL_SECONDS;
		res.status(200).json({
			tenantId,
			credentialId: entity.id,
			credentialType: entity.type,
			name: entity.name,
			data,
			...(oauth2 ? { oauth2 } : {}),
			ttlSeconds,
		});
	}
}
