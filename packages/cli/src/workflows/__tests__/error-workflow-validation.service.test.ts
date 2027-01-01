import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type { User, WorkflowEntity, WorkflowHistory } from '@n8n/db';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks/subworkflow-policy-checker';
import { NodeTypes } from '@/node-types';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type {
	PublishedWorkflowData,
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';

const ERROR_TRIGGER_TYPE = 'n8n-nodes-base.errorTrigger';

describe('ErrorWorkflowValidationService', () => {
	const user = mock<User>({ id: 'user-1' });
	const nodeTypes = mockInstance(NodeTypes);

	let workflowFinderService: WorkflowFinderService;
	let workflowPublishedDataService: WorkflowPublishedDataService;
	let subworkflowPolicyChecker: SubworkflowPolicyChecker;
	let workflowVersionedSettings: WorkflowVersionedSettingsService;
	let service: ErrorWorkflowValidationService;

	const buildErrorWorkflow = (overrides: Partial<WorkflowEntity> = {}) =>
		mock<WorkflowEntity>({
			id: 'err-wf',
			name: 'Error Handler',
			settings: {},
			activeVersionId: 'err-wf-v1',
			activeVersion: mock<WorkflowHistory>({
				nodes: [{ type: ERROR_TRIGGER_TYPE, disabled: false }] as INode[],
			}),
			...overrides,
		});

	const buildService = (useWorkflowPublicationService = false) => {
		const globalConfig = mock<GlobalConfig>({
			nodes: { errorTriggerType: ERROR_TRIGGER_TYPE },
			workflows: { useWorkflowPublicationService },
		});
		return new ErrorWorkflowValidationService(
			globalConfig,
			nodeTypes,
			workflowFinderService,
			workflowPublishedDataService,
			subworkflowPolicyChecker,
			workflowVersionedSettings,
		);
	};

	const findProblem = async (svc = service, parentEngineType?: 'v1' | 'v2') =>
		await svc.findProblem({
			errorWorkflowId: 'err-wf',
			parentWorkflowId: 'wf-1',
			parentEngineType,
			user,
		});

	beforeEach(() => {
		workflowFinderService = mock<WorkflowFinderService>();
		workflowPublishedDataService = mock<WorkflowPublishedDataService>();
		subworkflowPolicyChecker = mock<SubworkflowPolicyChecker>();
		workflowVersionedSettings = mock<WorkflowVersionedSettingsService>();
		// The engine of the published version wins over the live settings.
		vi.mocked(workflowVersionedSettings.forPublishedRun).mockImplementation(
			(settings, version) => ({ ...settings, ...version.settings }),
		);
		service = buildService();
	});

	it('accepts a published, callable workflow with an active Error Trigger', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());

		expect(await findProblem()).toBeUndefined();
	});

	it('requires read access, so a caller cannot probe ids outside their projects', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(null);

		expect(await findProblem()).toEqual({ reason: 'not-found' });
		expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
			'err-wf',
			user,
			['workflow:read'],
			expect.anything(),
		);
	});

	it('reports a workflow with no published version', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
			buildErrorWorkflow({ activeVersionId: null, activeVersion: null }),
		);

		expect(await findProblem()).toEqual({ reason: 'not-published', name: 'Error Handler' });
	});

	it('reports a published version whose Error Trigger is disabled', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
			buildErrorWorkflow({
				activeVersion: mock<WorkflowHistory>({
					nodes: [{ type: ERROR_TRIGGER_TYPE, disabled: true }] as INode[],
				}),
			}),
		);

		expect(await findProblem()).toEqual({
			reason: 'no-error-trigger',
			name: 'Error Handler',
			errorTriggerType: ERROR_TRIGGER_TYPE,
		});
	});

	it('reports a target whose caller policy excludes the parent workflow', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());
		vi.mocked(subworkflowPolicyChecker.check).mockRejectedValue(
			new SubworkflowPolicyDenialError({
				subworkflowId: 'err-wf',
				subworkflowProject: mock(),
				instanceUrl: 'http://localhost:5678',
				hasReadAccess: false,
			}),
		);

		expect(await findProblem()).toEqual({ reason: 'caller-policy', name: 'Error Handler' });
	});

	it('checks the policy against the parent workflow and the acting user', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());

		await findProblem();

		expect(subworkflowPolicyChecker.check).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'err-wf' }),
			'wf-1',
			undefined,
			'user-1',
		);
	});

	it('does not swallow an unexpected failure from the policy checker', async () => {
		vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());
		vi.mocked(subworkflowPolicyChecker.check).mockRejectedValue(new Error('db is down'));

		await expect(findProblem()).rejects.toThrow('db is down');
	});

	describe('the engine of the error workflow', () => {
		const withPublishedEngine = (engineType: 'v1' | 'v2', draftEngineType = engineType) =>
			buildErrorWorkflow({
				settings: { engineType: draftEngineType },
				activeVersion: mock<WorkflowHistory>({
					nodes: [{ type: ERROR_TRIGGER_TYPE, disabled: false }] as INode[],
					settings: { engineType },
				}),
			});

		it('reports an error workflow on engine v1 for a workflow on engine v2', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
				withPublishedEngine('v1'),
			);

			expect(await findProblem(service, 'v2')).toEqual({
				reason: 'engine-mismatch',
				name: 'Error Handler',
			});
		});

		it('reads the engine of the published version, not of the draft', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
				withPublishedEngine('v1', 'v2'),
			);

			expect(await findProblem(service, 'v2')).toEqual(
				expect.objectContaining({ reason: 'engine-mismatch' }),
			);
		});

		it('accepts an error workflow on engine v2 for a workflow on engine v2', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
				withPublishedEngine('v2'),
			);

			expect(await findProblem(service, 'v2')).toBeUndefined();
		});

		it.each([undefined, 'v1' as const])(
			'accepts an error workflow on engine v2 for a workflow on engine %s',
			async (parentEngineType) => {
				vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
					withPublishedEngine('v2'),
				);

				expect(await findProblem(service, parentEngineType)).toBeUndefined();
			},
		);
	});

	describe('with the workflow publication service on', () => {
		// Runtime reads the published version from the service in this mode, so
		// validation must read it from the same place or it would accept a version
		// runtime will never run.
		it('reads the published nodes from the publication service', async () => {
			const withPublicationService = buildService(true);
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());
			vi.mocked(workflowPublishedDataService.getPublishedWorkflowData).mockResolvedValue(
				mock<PublishedWorkflowData>({
					publishedVersion: mock<WorkflowHistory>({
						nodes: [{ type: ERROR_TRIGGER_TYPE }] as INode[],
					}),
				}),
			);

			expect(await findProblem(withPublicationService)).toBeUndefined();
			expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledWith('err-wf');
		});

		it('reports not-published when the service has no published version', async () => {
			const withPublicationService = buildService(true);
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());
			vi.mocked(workflowPublishedDataService.getPublishedWorkflowData).mockResolvedValue(null);

			expect(await findProblem(withPublicationService)).toEqual({
				reason: 'not-published',
				name: 'Error Handler',
			});
		});
	});

	describe('findProblemForAgent', () => {
		const findProblemForAgent = async () =>
			await service.findProblemForAgent({
				errorWorkflowId: 'err-wf',
				parentProjectId: 'project-1',
				user,
			});

		it('reports a workflow with no published version', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
				buildErrorWorkflow({ activeVersionId: null, activeVersion: null }),
			);

			expect(await findProblemForAgent()).toEqual({
				reason: 'not-published',
				name: 'Error Handler',
			});
		});

		it('reports a published version whose Error Trigger is disabled', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
				buildErrorWorkflow({
					activeVersion: mock<WorkflowHistory>({
						nodes: [{ type: ERROR_TRIGGER_TYPE, disabled: true }] as INode[],
					}),
				}),
			);

			expect(await findProblemForAgent()).toEqual({
				reason: 'no-error-trigger',
				name: 'Error Handler',
				errorTriggerType: ERROR_TRIGGER_TYPE,
			});
		});

		it('reports a target whose caller policy excludes the agent project', async () => {
			vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(buildErrorWorkflow());
			vi.mocked(subworkflowPolicyChecker.checkForProject).mockRejectedValue(
				new SubworkflowPolicyDenialError({
					subworkflowId: 'err-wf',
					subworkflowProject: mock(),
					instanceUrl: 'http://localhost:5678',
					hasReadAccess: false,
				}),
			);

			expect(await findProblemForAgent()).toEqual({
				reason: 'caller-policy',
				name: 'Error Handler',
			});
			expect(subworkflowPolicyChecker.checkForProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'err-wf' }),
				'project-1',
				'user-1',
			);
		});
	});
});
