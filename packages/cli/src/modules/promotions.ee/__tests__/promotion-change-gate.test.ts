import { ModuleRegistry } from '@n8n/backend-common';
import type { SharedWorkflowRepository, User } from '@n8n/db';
import { ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import {
	SkillService,
	SkillAccessService,
	SkillRuntimeService,
	SkillsGate,
} from '@/modules/skills';
import { userHasScopes } from '@/permissions.ee/check-access';

import type { ApplyPreviewService } from '../apply-preview.service';
import type { LocalPackageEntities } from '../local-package-entities.service';
import type { PromoteDependencyCheckService } from '../promote-dependency-check.service';
import type { PromotionCredentialSelectionService } from '../promotion-credential-selection.service';
import { PromotePreviewService } from '../promote-preview.service';
import { PromotionChangeService } from '../promotion-change.service';
import type { PromotionEnvironmentResolver } from '../promotion-environment.resolver';
import type { PromotionReviewGateService } from '../promotion-review-gate.service';
import { PromotionSkillSelectionService } from '../promotion-skill-selection.service';
import type { PromotionsService } from '../promotions.service';
import type { PromotionOperationInput } from '../promotions.types';

vi.mock('@/modules/n8n-packages/n8n-packages.service', () => ({
	N8nPackagesService: class {},
}));
vi.mock('@/services/folder.service', () => ({ FolderService: class {} }));
vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn().mockResolvedValue(true),
}));

// The mocked role check decides access, so one user serves every case.
const user = mock<User>();

const branched = (createBranchOnPromotion: boolean) =>
	mock<PromotionOperationInput>({
		environmentId: 'env-1',
		environmentName: 'Staging',
		providerType: 'gitlab',
		config: {
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'staging', createBranchOnPromotion },
		},
	});

describe('PromotionChangeService.getPreview review gate', () => {
	const promotionsService = mock<PromotionsService>();
	const environmentResolver = mock<PromotionEnvironmentResolver>();
	const reviewGate = mock<PromotionReviewGateService>();

	const service = new PromotionChangeService(
		new PromotionSkillSelectionService(
			mock<SkillsGate>({ isEnabled: false }),
			mock<SkillService>(),
			mock<SkillAccessService>(),
			mock<SkillRuntimeService>(),
			mock<ModuleRegistry>(),
		),
		promotionsService,
		mock<N8nPackagesService>(),
		mock<ApplyPreviewService>(),
		new PromotePreviewService(
			new PromotionSkillSelectionService(
				mock<SkillsGate>({ isEnabled: false }),
				mock<SkillService>(),
				mock<SkillAccessService>(),
				mock<SkillRuntimeService>(),
				mock<ModuleRegistry>(),
			),
			mock<N8nPackagesService>(),
			mock<SharedWorkflowRepository>(),
			reviewGate,
			mock<PromotionCredentialSelectionService>(),
			mock<PromoteDependencyCheckService>(),
		),
		mock<LocalPackageEntities>(),
		environmentResolver,
		mock(),
		mock<PromotionCredentialSelectionService>(),
	);

	beforeEach(() => {
		// The Git work starts with this read, so a test that expects no Git work asserts it is not called.
		promotionsService.readBranchPackage.mockReset();
		promotionsService.readBranchPackage.mockRejectedValue(new Error('compare ran'));
		environmentResolver.resolveForProject.mockReset();
		environmentResolver.resolveForProject.mockResolvedValue(branched(true));
		reviewGate.findPromoteBlocker.mockReset();
	});

	it('returns an empty preview with the blocker and skips the git work', async () => {
		reviewGate.findPromoteBlocker.mockResolvedValue({ code: 'reviewOpen', reviewId: 'review-1' });

		const preview = await service.getPreview(user, 'project-1', 'promote');

		expect(preview).toEqual({
			commitSha: null,
			source: { environmentId: 'env-1', branchName: 'staging' },
			environment: { name: 'Staging', providerType: 'gitlab', createBranchOnPromotion: true },
			resources: [],
			dependencies: [],
			blocker: { code: 'reviewOpen', reviewId: 'review-1' },
			revision: expect.any(String),
		});
		expect(reviewGate.findPromoteBlocker).toHaveBeenCalledWith('project-1', 'env-1');
		expect(promotionsService.readBranchPackage).not.toHaveBeenCalled();
	});

	it('does not run the gate when the promote pushes directly', async () => {
		environmentResolver.resolveForProject.mockResolvedValue(branched(false));

		await expect(service.getPreview(user, 'project-1', 'promote')).rejects.toThrow('compare ran');

		expect(reviewGate.findPromoteBlocker).not.toHaveBeenCalled();
	});

	it('does not run the gate for an apply preview', async () => {
		await expect(service.getPreview(user, 'project-1', 'apply')).rejects.toThrow('compare ran');

		expect(environmentResolver.resolveForProject).not.toHaveBeenCalled();
		expect(reviewGate.findPromoteBlocker).not.toHaveBeenCalled();
	});

	it('checks the role in the project before the gate', async () => {
		vi.mocked(userHasScopes).mockResolvedValueOnce(false);

		const preview = service.getPreview(user, 'project-1', 'promote');

		await expect(preview).rejects.toThrow(ForbiddenError);
		await expect(preview).rejects.toThrow('requires the promotions:promote scope');
		expect(userHasScopes).toHaveBeenCalledWith(user, ['promotions:promote'], false, {
			projectId: 'project-1',
		});
		expect(environmentResolver.resolveForProject).not.toHaveBeenCalled();
		expect(reviewGate.findPromoteBlocker).not.toHaveBeenCalled();
		expect(promotionsService.readBranchPackage).not.toHaveBeenCalled();
	});
});
