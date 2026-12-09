import type { ServiceAccountAccessResponse } from '@n8n/api-types';
import { ServiceAccountRepository } from '@n8n/db';
import { Get, GlobalScope, Param, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';

import { AgentResourceGrantService } from './agent-resource-grant.service';
import { AgentRepository } from './repositories/agent.repository';

/**
 * The access overview of any service account. An agent account also shows
 * the grants of its agent. It lives in the agents module because only agents
 * have grants today.
 */
@RestController('/service-accounts')
export class ServiceAccountAccessController {
	constructor(
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly agentRepository: AgentRepository,
		private readonly grants: AgentResourceGrantService,
	) {}

	@Get('/:accountId/access')
	@GlobalScope('user:update')
	async getAccess(
		_req: unknown,
		_res: unknown,
		@Param('accountId') accountId: string,
	): Promise<ServiceAccountAccessResponse> {
		const account = await this.serviceAccountRepository.findById(accountId);
		if (!account) throw new NotFoundError(`Service account "${accountId}" not found`);

		const agentRef = await this.agentRepository.findByIdentityId(accountId);
		const agent = agentRef ? await this.agentRepository.findById(agentRef.id) : null;
		return await this.grants.describeAccount(accountId, agent ?? undefined);
	}
}
