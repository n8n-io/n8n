import type { LicenseState, Logger } from '@n8n/backend-common';
import type { InstanceSettingsLoaderConfig } from '@n8n/config';
import {
	PERSONAL_SPACE_PUBLISHING_SETTING,
	PERSONAL_SPACE_SHARING_SETTING,
} from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { MfaService } from '@/mfa/mfa.service';
import type { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import type { SecuritySettingsService } from '@/services/security-settings.service';
import type { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';

import { InstanceBootstrappingError } from '../instance-bootstrapping.error';
import { SecurityPolicyInstanceSettingsLoader } from '../loaders/security-policy.instance-settings-loader';

describe('SecurityPolicyInstanceSettingsLoader', () => {
	const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
	const mfaService = mock<MfaService>();
	const securitySettingsService = mock<SecuritySettingsService>();
	const workflowReviewPolicyService = mock<WorkflowReviewPolicyService>();
	const instanceRedactionEnforcementService = mock<InstanceRedactionEnforcementService>();
	const licenseState = mock<LicenseState>();

	const createLoader = (configOverrides: Partial<InstanceSettingsLoaderConfig> = {}) => {
		const config = {
			securityPolicyManagedByEnv: false,
			mfaEnforcedEnabled: false,
			personalSpacePublishingEnabled: true,
			personalSpaceSharingEnabled: true,
			workflowReviewsEnabled: false,
			workflowReviewsAlwaysRequired: false,
			dataRedactionEnforcementScope: 'none',
			...configOverrides,
		} as InstanceSettingsLoaderConfig;

		return new SecurityPolicyInstanceSettingsLoader(
			config,
			securitySettingsService,
			mfaService,
			workflowReviewPolicyService,
			instanceRedactionEnforcementService,
			licenseState,
			logger,
		);
	};

	beforeEach(() => {
		vi.resetAllMocks();
		logger.scoped.mockReturnThis();
		workflowReviewPolicyService.update.mockResolvedValue({
			before: { enabled: false },
			after: { enabled: false },
		});
		licenseState.isDataRedactionLicensed.mockReturnValue(true);
	});

	describe('data redaction enforcement scope', () => {
		it.each([
			{ scope: 'none', floor: 'off' },
			{ scope: 'production', floor: 'production' },
			{ scope: 'manual-and-production', floor: 'all' },
		])(
			'should set the redaction floor to "$floor" when the scope is "$scope"',
			async ({ scope, floor }) => {
				await createLoader({
					securityPolicyManagedByEnv: true,
					dataRedactionEnforcementScope: scope,
				}).run();

				expect(instanceRedactionEnforcementService.set).toHaveBeenCalledWith(floor);
			},
		);

		it('should turn enforcement off when the variable is not set', async () => {
			await createLoader({ securityPolicyManagedByEnv: true }).run();

			expect(instanceRedactionEnforcementService.set).toHaveBeenCalledWith('off');
		});

		it('should reject an invalid value before it applies any setting', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				dataRedactionEnforcementScope: 'off',
			});

			const run = loader.run();
			await expect(run).rejects.toThrow(InstanceBootstrappingError);
			await expect(run).rejects.toThrow(
				'N8N_DATA_REDACTION_ENFORCEMENT_SCOPE must be one of: none, production, manual-and-production',
			);
			expect(instanceRedactionEnforcementService.set).not.toHaveBeenCalled();
			expect(mfaService.enforceMFA).not.toHaveBeenCalled();
		});

		it('should not change the redaction floor when the security policy is not managed by env', async () => {
			await createLoader({ dataRedactionEnforcementScope: 'manual-and-production' }).run();

			expect(instanceRedactionEnforcementService.set).not.toHaveBeenCalled();
		});

		it('should warn but still set the floor when data redaction is not licensed', async () => {
			licenseState.isDataRedactionLicensed.mockReturnValue(false);

			await createLoader({
				securityPolicyManagedByEnv: true,
				dataRedactionEnforcementScope: 'manual-and-production',
			}).run();

			expect(instanceRedactionEnforcementService.set).toHaveBeenCalledWith('all');
			expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('license'));
		});
	});

	describe('when N8N_SECURITY_POLICY_MANAGED_BY_ENV is false', () => {
		it('should skip when securityPolicyManagedByEnv is false', async () => {
			const loader = createLoader();

			const result = await loader.run();

			expect(result).toBe('skipped');
			expect(mfaService.enforceMFA).not.toHaveBeenCalled();
			expect(securitySettingsService.setPersonalSpaceSetting).not.toHaveBeenCalled();
			expect(workflowReviewPolicyService.update).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledWith(
				expect.stringContaining('not managed by environment variables'),
			);
		});

		it('should skip without applying when mfaEnforcedEnabled is true', async () => {
			const loader = createLoader({ mfaEnforcedEnabled: true });

			const result = await loader.run();

			expect(result).toBe('skipped');
			expect(mfaService.enforceMFA).not.toHaveBeenCalled();
			expect(securitySettingsService.setPersonalSpaceSetting).not.toHaveBeenCalled();
		});

		it('should skip without applying when personalSpacePublishingEnabled is false', async () => {
			const loader = createLoader({ personalSpacePublishingEnabled: false });

			const result = await loader.run();

			expect(result).toBe('skipped');
			expect(mfaService.enforceMFA).not.toHaveBeenCalled();
			expect(securitySettingsService.setPersonalSpaceSetting).not.toHaveBeenCalled();
		});

		it('should skip without applying when personalSpaceSharingEnabled is false', async () => {
			const loader = createLoader({ personalSpaceSharingEnabled: false });

			const result = await loader.run();

			expect(result).toBe('skipped');
			expect(mfaService.enforceMFA).not.toHaveBeenCalled();
			expect(securitySettingsService.setPersonalSpaceSetting).not.toHaveBeenCalled();
		});
	});

	describe('when N8N_SECURITY_POLICY_MANAGED_BY_ENV is true', () => {
		it('should enforce MFA when mfaEnforcedEnabled is true', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				mfaEnforcedEnabled: true,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(mfaService.enforceMFA).toHaveBeenCalledWith(true);
		});

		it('should disable MFA enforcement when mfaEnforcedEnabled is false', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				mfaEnforcedEnabled: false,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(mfaService.enforceMFA).toHaveBeenCalledWith(false);
		});

		it('should enable personal space publishing when personalSpacePublishingEnabled is true', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				personalSpacePublishingEnabled: true,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_PUBLISHING_SETTING,
				true,
			);
		});

		it('should disable personal space publishing when personalSpacePublishingEnabled is false', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				personalSpacePublishingEnabled: false,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_PUBLISHING_SETTING,
				false,
			);
		});

		it('should enable personal space sharing when personalSpaceSharingEnabled is true', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				personalSpaceSharingEnabled: true,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_SHARING_SETTING,
				true,
			);
		});

		it('should disable personal space sharing when personalSpaceSharingEnabled is false', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				personalSpaceSharingEnabled: false,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_SHARING_SETTING,
				false,
			);
		});

		it('should apply workflow reviews with approval always required from the environment', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				workflowReviewsEnabled: true,
				workflowReviewsAlwaysRequired: true,
			});

			await loader.run();

			expect(workflowReviewPolicyService.update).toHaveBeenCalledWith({
				enabled: true,
				alwaysRequired: true,
			});
		});

		it('should turn workflow reviews off when the environment does not enable them', async () => {
			const loader = createLoader({ securityPolicyManagedByEnv: true });

			await loader.run();

			expect(workflowReviewPolicyService.update).toHaveBeenCalledWith({
				enabled: false,
				alwaysRequired: false,
			});
		});

		it('should warn when the environment turns a workflow review control off', async () => {
			workflowReviewPolicyService.update.mockResolvedValue({
				before: { enabled: true, alwaysRequired: true },
				after: { enabled: false, alwaysRequired: false },
			});

			await createLoader({ securityPolicyManagedByEnv: true }).run();

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_REVIEWS_ENABLED'),
			);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_REVIEWS_ALWAYS_REQUIRED'),
			);
		});

		it.each([
			{
				before: { enabled: true, alwaysRequired: true },
				after: { enabled: true, alwaysRequired: true },
			},
			{ before: { enabled: false }, after: { enabled: false, alwaysRequired: false } },
		])('should not warn when no workflow review control goes from on to off', async (policy) => {
			workflowReviewPolicyService.update.mockResolvedValue(policy);

			await createLoader({ securityPolicyManagedByEnv: true }).run();

			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should log info message about override being enabled', async () => {
			const loader = createLoader({ securityPolicyManagedByEnv: true });

			await loader.run();

			expect(logger.info).toHaveBeenCalledWith(
				expect.stringContaining('N8N_SECURITY_POLICY_MANAGED_BY_ENV is enabled'),
			);
		});

		it('should apply all settings together', async () => {
			const loader = createLoader({
				securityPolicyManagedByEnv: true,
				mfaEnforcedEnabled: true,
				personalSpacePublishingEnabled: false,
				personalSpaceSharingEnabled: false,
			});

			const result = await loader.run();

			expect(result).toBe('created');
			expect(mfaService.enforceMFA).toHaveBeenCalledWith(true);
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_PUBLISHING_SETTING,
				false,
			);
			expect(securitySettingsService.setPersonalSpaceSetting).toHaveBeenCalledWith(
				PERSONAL_SPACE_SHARING_SETTING,
				false,
			);
		});
	});
});
