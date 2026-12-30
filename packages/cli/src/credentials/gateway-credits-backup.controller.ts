// Experiment cleanup (171_gateway_credits_adoption_nudges)
import type { GatewayCreditsBackupAvailability } from '@n8n/api-types';
import { CredentialsFinderService } from '@n8n/backend-services';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, Licensed, Param, ProjectScope, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';

import { CredentialsHelper } from '@/credentials-helper';
import { getBase } from '@/workflow-execute-additional-data';

@RestController('/credentials')
export class GatewayCreditsBackupController {
	constructor(
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly credentialsHelper: CredentialsHelper,
	) {}

	/** Tells the editor whether the backup can run. The response has no credential data. */
	@Licensed('feat:aiGateway')
	@Get('/:credentialId/gateway-credits-backup')
	@ProjectScope('credential:read')
	async getAvailability(
		req: AuthenticatedRequest,
		_res: unknown,
		@Param('credentialId') credentialId: string,
	): Promise<GatewayCreditsBackupAvailability> {
		const credential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			req.user,
			['credential:read'],
		);
		if (!credential) throw new NotFoundError('Credential not found');

		const { id, name, type } = credential;
		const additionalData = await getBase({ userId: req.user.id });
		const own = await this.credentialsHelper.getDecrypted(
			additionalData,
			{ id, name },
			type,
			'internal',
		);
		return {
			unavailableReason: await this.credentialsHelper.getGatewayCreditsBackupUnavailableReason(
				type,
				own,
				additionalData,
				'internal',
			),
		};
	}
}
