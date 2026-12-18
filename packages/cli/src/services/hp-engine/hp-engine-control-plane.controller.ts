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
import type { IWorkflowBase } from 'n8n-workflow';

import { HpEngineDispatcher } from './hp-engine-dispatcher.service';
import type { HpRoutingExplanation } from './hp-engine.types';

/** How long `wfrt-rs` may cache a resolved credential before asking again. */
const CREDENTIAL_TTL_SECONDS = 60;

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
		const expectedToken = this.engineConfig.hpEngineControlPlaneToken;
		const allowedId = this.engineConfig.hpEngineN8nApiCredentialId;
		if (!expectedToken) throw new NotFoundError('Not found');

		const header = req.headers.authorization ?? '';
		const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
		if (!given || !tokensMatch(given, expectedToken)) {
			res.status(401).json({ message: 'Unauthorized' });
			return;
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

		const entity = await this.credentialsRepository.findOneBy({ id: credentialId });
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

		const data = await new Credentials(
			{ id: entity.id, name: entity.name },
			entity.type,
			entity.data,
		).getData();

		res.status(200).json({
			tenantId,
			credentialId: entity.id,
			credentialType: entity.type,
			name: entity.name,
			data,
			ttlSeconds: CREDENTIAL_TTL_SECONDS,
		});
	}
}
