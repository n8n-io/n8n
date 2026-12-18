import type { LicenseState, Logger } from '@n8n/backend-common';
import type {
	Project,
	ProjectWorkflowReviewSettingsRepository,
	Settings,
	SettingsRepository,
	SharedWorkflowRepository,
	TransactionRunner,
	WorkflowReviewRequest,
	WorkflowReviewRequestRepository,
} from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';

import { WorkflowReviewFeatureGate } from '../workflow-review-feature-gate.service';
import { WorkflowReviewPublishGuard } from '../workflow-review-publish-guard.service';
import { WorkflowReviewRequirementService } from '../workflow-review-requirement.service';

const POLICY_KEY = 'security.workflowReviews';
const WORKFLOW_ID = 'workflow-1';
const target = { versionId: 'version-2' };

type GuardOptions = {
	/** The stored `security.workflowReviews` row. `null` means the row was never written. */
	policyValue: string | null;
	openReview?: WorkflowReviewRequest['decision'];
	approvedVersions?: string[];
	projectType?: Project['type'];
};

type GuardFixture = {
	guard: WorkflowReviewPublishGuard;
	logger: Logger;
	settingsRepository: SettingsRepository;
};

/**
 * The real policy service, feature gate, requirement service and publish guard, with only the
 * database tables, the license SDK and the logger replaced. This is the same chain a publish
 * runs through.
 */
function buildGuard({
	policyValue,
	openReview,
	approvedVersions = [],
	projectType = 'team',
}: GuardOptions): GuardFixture {
	const settingsRepository = mock<SettingsRepository>();
	settingsRepository.findByKey.mockResolvedValue(
		policyValue === null ? null : mock<Settings>({ key: POLICY_KEY, value: policyValue }),
	);

	const licenseState = mock<LicenseState>();
	licenseState.isWorkflowReviewsLicensed.mockReturnValue(true);

	const logger = mock<Logger>();
	const policyService = new WorkflowReviewPolicyService(
		settingsRepository,
		mock<TransactionRunner>(),
		logger,
	);
	const featureGate = new WorkflowReviewFeatureGate(licenseState, policyService);

	const reviewRequestRepository = mock<WorkflowReviewRequestRepository>();
	reviewRequestRepository.findOpenRequestForWorkflow.mockResolvedValue(
		openReview === undefined
			? null
			: mock<WorkflowReviewRequest>({ id: 'review-1', decision: openReview }),
	);
	reviewRequestRepository.hasApprovedReviewForVersion.mockImplementation(
		async (_workflowId, versionId) => approvedVersions.includes(versionId),
	);

	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	sharedWorkflowRepository.getWorkflowOwningProject.mockResolvedValue(
		mock<Project>({ id: 'project-1', type: projectType }),
	);

	const projectSettingsRepository = mock<ProjectWorkflowReviewSettingsRepository>();
	projectSettingsRepository.getRequirements.mockResolvedValue({
		requiredByProject: false,
		requiredByInstance: false,
	});

	const requirementService = new WorkflowReviewRequirementService(
		featureGate,
		sharedWorkflowRepository,
		projectSettingsRepository,
	);

	const guard = new WorkflowReviewPublishGuard(
		featureGate,
		reviewRequestRepository,
		requirementService,
	);

	return { guard, logger, settingsRepository };
}

describe('workflow review policy read failures', () => {
	it.each([
		['a truncated row', '{"enabled":true,"alwaysRequired":tr'],
		['a schema-invalid row', '{"enabled":"yes","alwaysRequired":true}'],
	])('requires a review when the stored policy is %s', async (_label, policyValue) => {
		const { guard, logger } = buildGuard({ policyValue });

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).rejects.toMatchObject({
			httpStatusCode: 409,
			details: { reason: 'review_required', versionId: 'version-2' },
		});
		expect(logger.warn).toHaveBeenCalled();
	});

	it('allows a version that was approved before the policy became unreadable', async () => {
		const { guard } = buildGuard({
			policyValue: '{"enabled":true,"alwaysRequired":tr',
			approvedVersions: ['version-2'],
		});

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).resolves.toBeUndefined();
	});

	it('reports the open review when the stored policy cannot be read', async () => {
		const { guard } = buildGuard({
			policyValue: '{"enabled":true,"alwaysRequired":tr',
			openReview: 'changes_requested',
		});

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).rejects.toMatchObject({
			httpStatusCode: 409,
			details: { reason: 'changes_requested', workflowReviewRequestId: 'review-1' },
		});
	});

	it('does not block a personal project when the stored policy is unreadable', async () => {
		const { guard } = buildGuard({
			policyValue: '{"enabled":true,"alwaysRequired":tr',
			projectType: 'personal',
		});

		// A personal project is never subject to the review requirement, and the project type
		// is independent of the unreadable policy row.
		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).resolves.toBeUndefined();
	});

	it('keeps the documented default when the policy row was never written', async () => {
		const { guard, logger } = buildGuard({ policyValue: null });

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).resolves.toBeUndefined();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('allows a version with an approved review under a readable policy', async () => {
		const { guard } = buildGuard({
			policyValue: JSON.stringify({ enabled: true, alwaysRequired: true }),
			approvedVersions: ['version-2'],
		});

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).resolves.toBeUndefined();
	});

	it('still requires a review under a readable policy', async () => {
		const { guard } = buildGuard({
			policyValue: JSON.stringify({ enabled: true, alwaysRequired: true }),
		});

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).rejects.toMatchObject({
			httpStatusCode: 409,
			details: { reason: 'review_required', versionId: 'version-2' },
		});
	});

	it('does not allow a publish when the policy is repaired between the two reads', async () => {
		const truncated = '{"enabled":true,"alwaysRequired":tr';
		const repaired = JSON.stringify({ enabled: true, alwaysRequired: true });
		const { guard, settingsRepository } = buildGuard({ policyValue: truncated });
		settingsRepository.findByKey
			.mockResolvedValueOnce(mock<Settings>({ key: POLICY_KEY, value: truncated }))
			.mockResolvedValueOnce(mock<Settings>({ key: POLICY_KEY, value: repaired }));

		await expect(guard.assertCanPublish(WORKFLOW_ID, target)).rejects.toMatchObject({
			httpStatusCode: 409,
			details: { reason: 'review_required', versionId: 'version-2' },
		});
		expect(settingsRepository.findByKey).toHaveBeenCalledTimes(1);
	});
});
