import type { ServiceAccountAccessResponse } from '@n8n/api-types';
import { ServiceAccountRepository } from '@n8n/db';
import { Get, GlobalScope, Param, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';

import { AgentConnectionService } from './agent-connection.service';
import { AgentRepository } from './repositories/agent.repository';

/**
 * The access overview of any service account. An agent account also shows
 * its connections. It lives in the agents module because only agent accounts
 * have connections today.
 */
@RestController('/service-accounts')
export class ServiceAccountAccessController {
	constructor(
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly agentRepository: AgentRepository,
		private readonly connections: AgentConnectionService,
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
		return await this.connections.describeAccount(accountId, agent ?? undefined);
	}
}
