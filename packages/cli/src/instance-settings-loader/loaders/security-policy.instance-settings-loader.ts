import type { RedactionFloor } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import {
	PERSONAL_SPACE_PUBLISHING_SETTING,
	PERSONAL_SPACE_SHARING_SETTING,
} from '@n8n/permissions';

import { MfaService } from '@/mfa/mfa.service';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { SecuritySettingsService } from '@/services/security-settings.service';
import { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';

import { InstanceBootstrappingError } from '../instance-bootstrapping.error';

const REDACTION_SCOPE_ENV = 'N8N_DATA_REDACTION_ENFORCEMENT_SCOPE';

// The env values follow the names in the docs, not the stored floor values.
const REDACTION_SCOPE_TO_FLOOR: Record<string, RedactionFloor> = {
	none: 'off',
	production: 'production',
	'manual-and-production': 'all',
};

@Service()
export class SecurityPolicyInstanceSettingsLoader {
	constructor(
		private readonly instanceSettingsLoaderConfig: InstanceSettingsLoaderConfig,
		private readonly securitySettingsService: SecuritySettingsService,
		private readonly mfaService: MfaService,
		private readonly workflowReviewPolicyService: WorkflowReviewPolicyService,
		private readonly instanceRedactionEnforcementService: InstanceRedactionEnforcementService,
		private readonly licenseState: LicenseState,
		private logger: Logger,
	) {
		this.logger = this.logger.scoped('instance-settings-loader');
	}

	async run(): Promise<'created' | 'skipped'> {
		const {
			securityPolicyManagedByEnv,
			mfaEnforcedEnabled,
			personalSpacePublishingEnabled,
			personalSpaceSharingEnabled,
			workflowReviewsEnabled,
			workflowReviewsAlwaysRequired,
			dataRedactionEnforcementScope,
		} = this.instanceSettingsLoaderConfig;

		if (!securityPolicyManagedByEnv) {
			this.logger.debug('Security policy is not managed by environment variables, skipping');
			return 'skipped';
		}

		// Validate before any write, so a bad value does not leave a half-applied policy.
		const redactionFloor = this.parseRedactionFloor(dataRedactionEnforcementScope);

		this.logger.info(
			'N8N_SECURITY_POLICY_MANAGED_BY_ENV is enabled — applying security policy env vars',
		);

		await this.mfaService.enforceMFA(mfaEnforcedEnabled);

		await this.securitySettingsService.setPersonalSpaceSetting(
			PERSONAL_SPACE_PUBLISHING_SETTING,
			personalSpacePublishingEnabled,
		);

		await this.securitySettingsService.setPersonalSpaceSetting(
			PERSONAL_SPACE_SHARING_SETTING,
			personalSpaceSharingEnabled,
		);

		const { before, after } = await this.workflowReviewPolicyService.update({
			enabled: workflowReviewsEnabled,
			alwaysRequired: workflowReviewsAlwaysRequired,
		});

		if (before.enabled && !after.enabled) {
			this.logger.warn(
				'Workflow reviews were turned off because N8N_WORKFLOW_REVIEWS_ENABLED is not true',
			);
		}
		if (before.alwaysRequired && !after.alwaysRequired) {
			this.logger.warn(
				'Required workflow reviews were turned off because N8N_WORKFLOW_REVIEWS_ALWAYS_REQUIRED is not true',
			);
		}

		await this.applyRedactionFloor(redactionFloor);

		return 'created';
	}

	private parseRedactionFloor(value: string): RedactionFloor {
		if (!Object.hasOwn(REDACTION_SCOPE_TO_FLOOR, value)) {
			throw new InstanceBootstrappingError(
				`${REDACTION_SCOPE_ENV} must be one of: ${Object.keys(REDACTION_SCOPE_TO_FLOOR).join(', ')}. Received: "${value}"`,
			);
		}
		return REDACTION_SCOPE_TO_FLOOR[value];
	}

	private async applyRedactionFloor(next: RedactionFloor): Promise<void> {
		await this.instanceRedactionEnforcementService.set(next);

		if (next !== 'off' && !this.licenseState.isDataRedactionLicensed()) {
			this.logger.warn(
				`${REDACTION_SCOPE_ENV} is "${next}", but n8n does not redact execution data until the instance has a data redaction license`,
			);
		}
	}
}
