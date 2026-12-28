import { LicenseState, Logger } from '@n8n/backend-common';
import type {
	EventService,
	ExecutionRedactionOptions,
	RedactableExecution,
} from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { WorkflowRepository, type Project, type User } from '@n8n/db';
import type { INode, IRunExecutionData, ITaskData, WorkflowExecuteMode } from 'n8n-workflow';
import { shouldRedactExecutionOutput } from 'n8n-workflow';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { ForbiddenError, ScopeForbiddenError } from '@n8n/errors';

import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { InstanceRedactionEnforcementService } from '../../instance-redaction-enforcement.service';
import { ExecutionRedactionService } from '../execution-redaction.service';
import { FullItemRedactionStrategy } from '../strategies/full-item-redaction.strategy';

describe('ExecutionRedactionService', () => {
	const logger = mockInstance(Logger);
	const licenseState = mockInstance(LicenseState);
	const workflowFinderService = mockInstance(WorkflowFinderService);
	const eventService = mock<EventService>();
	const fullItemRedactionStrategy = mockInstance(FullItemRedactionStrategy);
	const credentialsPermissionChecker = mockInstance(CredentialsPermissionChecker);
	const workflowRepository = mockInstance(WorkflowRepository);
	const instanceRedactionEnforcementService = mockInstance(InstanceRedactionEnforcementService);
	const ownershipService = mockInstance(OwnershipService);

	let service: ExecutionRedactionService;

	const mockUser = {
		id: 'user-123',
		email: 'test@example.com',
		firstName: 'Test',
		lastName: 'User',
		role: 'global:owner',
	} as unknown as User;

	beforeEach(() => {
		vi.clearAllMocks();
		licenseState.isDataRedactionLicensed.mockReturnValue(true);
		service = new ExecutionRedactionService(
			logger,
			licenseState,
			workflowFinderService,
			eventService,
			fullItemRedactionStrategy,
			credentialsPermissionChecker,
			workflowRepository,
			instanceRedactionEnforcementService,
			ownershipService,
		);
		instanceRedactionEnforcementService.get.mockResolvedValue('off');
		workflowRepository.findSettings.mockResolvedValue(undefined);
		// Default: user lacks execution:reveal scope
		workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
		fullItemRedactionStrategy.apply.mockResolvedValue(undefined);
		// Default: no deleted credential was recorded
		credentialsPermissionChecker.findDeletedCredentialAccessForUser.mockResolvedValue({
			recorded: new Set(),
			usable: new Set(),
		});
		// Default: the workflow lives in a team project
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'team-project', type: 'team' }),
		);
		// Default: no team project owns a credential that a sub-workflow reported
		credentialsPermissionChecker.findTeamOwnedCredentialIds.mockResolvedValue(new Set());
		// Default: viewer can use every credential
		credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
			inaccessible: [],
			deleted: [],
		});
		// Stand-in for the real extraction logic (covered by
		// credentials-permission-checker.test.ts): the ids of enabled nodes'
		// credentials, so fixtures built with `nodeWithCredential` behave as
		// the real collaborator would for this orchestrator's own tests.
		credentialsPermissionChecker.getCredentialIdsForNodes.mockImplementation((nodes: INode[]) => [
			...new Set(
				nodes
					.filter((n) => !n.disabled && n.credentials)
					.flatMap((n) => Object.values(n.credentials!))
					.map((c) => c.id)
					.filter((id): id is string => Boolean(id)),
			),
		]);
	});

	const makeExecution = (
		overrides: {
			mode?: WorkflowExecuteMode;
			workflowId?: string;
			policy?: 'none' | 'all' | 'non-manual';
			channels?: { production: boolean; manual: boolean };
			workflowSettingsPolicy?: 'none' | 'all' | 'non-manual';
			withRuntimeData?: boolean;
			withDynamicCredentials?: boolean;
			usesDynamicCredentials?: boolean;
			executedByUserId?: string | null;
			subWorkflowRedaction?: { production: boolean; manual: boolean };
			nodes?: INode[];
		} = {},
	): RedactableExecution => {
		const {
			mode = 'manual',
			workflowId = 'workflow-123',
			policy,
			channels,
			workflowSettingsPolicy,
			withRuntimeData = true,
			withDynamicCredentials = false,
			usesDynamicCredentials = false,
			executedByUserId = null,
			subWorkflowRedaction,
			nodes = [],
		} = overrides;

		const executionData: IRunExecutionData['executionData'] = {
			contextData: {},
			nodeExecutionStack: [],
			metadata: {},
			waitingExecution: {},
			waitingExecutionSource: null,
		};

		if (withRuntimeData && (policy !== undefined || channels !== undefined)) {
			const redaction = channels
				? { version: 2 as const, production: channels.production, manual: channels.manual }
				: { version: 1 as const, policy: policy! };
			executionData.runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: mode,
				redaction,
				...(withDynamicCredentials ? { credentials: 'encrypted-credential-context' } : {}),
			};
		} else if (withDynamicCredentials) {
			executionData.runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: mode,
				credentials: 'encrypted-credential-context',
			};
		}

		// Stamp the private-credential flag onto runtimeData, mirroring what
		// `DynamicCredentialsContextHook` does at execution start. Set without a
		// runData `usedDynamicCredentials` flag, this models a run that failed or
		// stopped before the private credential resolved.
		if (usesDynamicCredentials) {
			executionData.runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: mode,
				...executionData.runtimeData,
				usesDynamicCredentials: true,
			};
		}

		// Stamp the executing user onto runtimeData, mirroring what
		// `establishExecutionContext` does for manual runs. Ensure runtimeData
		// exists even when no policy/dynamic-credentials block created it.
		if (executedByUserId !== null) {
			executionData.runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: mode,
				...executionData.runtimeData,
				executedByUserId,
			};
		}

		// Stamp the channels a sub-workflow reported, mirroring what
		// `BaseExecuteContext.executeWorkflow` does when a sub-workflow returns.
		if (subWorkflowRedaction) {
			executionData.runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: mode,
				...executionData.runtimeData,
				subWorkflowRedaction,
			};
		}

		const runData = withDynamicCredentials
			? {
					SomeNode: [{ startTime: 0, executionTime: 0, usedDynamicCredentials: true } as ITaskData],
				}
			: {};

		return {
			id: 'execution-123',
			mode,
			workflowId,
			data: {
				version: 1,
				resultData: { runData },
				executionData,
			},
			workflowData: {
				settings: workflowSettingsPolicy ? { redactionPolicy: workflowSettingsPolicy } : {},
				nodes,
			},
		} as unknown as RedactableExecution;
	};

	const nodeWithCredential = (credentialId: string, overrides: Partial<INode> = {}): INode =>
		({
			id: 'node-1',
			name: 'SomeNode',
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: { someCredential: { id: credentialId, name: 'Some Credential' } },
			...overrides,
		}) as unknown as INode;

	describe('processExecution (single-item wrapper)', () => {
		it('delegates to processExecutions and returns the same execution', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			const options: ExecutionRedactionOptions = { user: mockUser };

			const spy = vi.spyOn(service, 'processExecutions');
			const result = await service.processExecution(execution, options);

			expect(spy).toHaveBeenCalledWith([execution], options);
			expect(result).toBe(execution);
		});
	});

	describe('processExecutions (batch)', () => {
		it('does nothing for an empty array', async () => {
			const options: ExecutionRedactionOptions = { user: mockUser };
			await service.processExecutions([], options);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('skips data-less executions and still processes the rest', async () => {
			// A queued (`status: new`) execution row whose `executionData.data`
			// has not been written yet returns `data: undefined` from the
			// repository's unflatten path. Surfaces under parallel evaluation
			// when several rows linger in `new` state long enough for FE
			// polling to catch them. The service must short-circuit those
			// rows without crashing the rest of the batch.
			const populated = makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' });
			const dataless = {
				id: 'queued-1',
				mode: 'trigger' as WorkflowExecuteMode,
				workflowId: 'wf-2',
				data: undefined,
				workflowData: { settings: {}, nodes: [] },
			} as unknown as RedactableExecution;
			const options: ExecutionRedactionOptions = { user: mockUser };

			await expect(
				service.processExecutions([dataless, populated], options),
			).resolves.toBeUndefined();

			// The populated row still triggered the DB scope check, the
			// data-less one did not contribute its workflow id to the query.
			const [calledIds] = workflowFinderService.findWorkflowIdsWithScopeForUser.mock.calls[0];
			expect(new Set(calledIds)).toEqual(new Set(['wf-1']));
		});

		it('skips data-less executions on the reveal-success path (audit-emit)', async () => {
			// Reveal-success audit loop reads `resolvePolicy(execution)`, which
			// dereferences `.data.executionData`. With a data-less row in the
			// batch, the success path used to 500 even though the data-less
			// row had no payload to reveal. Verify the audit event fires for
			// the populated row and not for the data-less one.
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));
			const populated = makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' });
			const dataless = {
				id: 'queued-1',
				mode: 'trigger' as WorkflowExecuteMode,
				workflowId: 'wf-2',
				data: undefined,
				workflowData: { settings: {}, nodes: [] },
			} as unknown as RedactableExecution;
			const options: ExecutionRedactionOptions = {
				user: mockUser,
				redactExecutionData: false,
			};

			await expect(
				service.processExecutions([dataless, populated], options),
			).resolves.toBeUndefined();

			const revealedCalls = eventService.emit.mock.calls.filter(
				([eventName]) => eventName === 'execution-data-revealed',
			);
			expect(revealedCalls).toHaveLength(1);
			expect(revealedCalls[0][1]).toEqual(
				expect.objectContaining({ executionId: populated.id, workflowId: 'wf-1' }),
			);
		});

		it('uses a single DB query for N executions (policy-driven)', async () => {
			const executions = [
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' }),
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-2' }),
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' }),
			];
			const options: ExecutionRedactionOptions = { user: mockUser };

			await service.processExecutions(executions, options);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledTimes(1);
			const [calledIds] = workflowFinderService.findWorkflowIdsWithScopeForUser.mock.calls[0];
			expect(new Set(calledIds)).toEqual(new Set(['wf-1', 'wf-2']));
		});

		it('does not call DB when all executions pass policyAllowsReveal (policy=none)', async () => {
			const executions = [
				makeExecution({ policy: 'none', mode: 'trigger' }),
				makeExecution({ policy: 'none', mode: 'manual' }),
			];
			const options: ExecutionRedactionOptions = { user: mockUser };

			await service.processExecutions(executions, options);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('calls FullItemRedactionStrategy only for executions needing redaction in a mixed list', async () => {
			const noneExecution = makeExecution({
				policy: 'none',
				mode: 'trigger',
				workflowId: 'wf-none',
			});
			const allExecution = makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-all' });
			const nonManualManual = makeExecution({
				policy: 'non-manual',
				mode: 'manual',
				workflowId: 'wf-nm',
			});
			const nonManualTrigger = makeExecution({
				policy: 'non-manual',
				mode: 'trigger',
				workflowId: 'wf-nm',
			});
			const options: ExecutionRedactionOptions = { user: mockUser };

			await service.processExecutions(
				[noneExecution, allExecution, nonManualManual, nonManualTrigger],
				options,
			);

			// Only wf-all and wf-nm needed DB check
			const [calledIds] = workflowFinderService.findWorkflowIdsWithScopeForUser.mock.calls[0];
			expect(new Set(calledIds)).toEqual(new Set(['wf-all', 'wf-nm']));

			// FullItemRedactionStrategy called only for allExecution and nonManualTrigger
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(2);
		});

		it('uses a single DB query for N executions when redactExecutionData === true', async () => {
			const executions = [
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' }),
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-2' }),
			];
			const options: ExecutionRedactionOptions = { user: mockUser, redactExecutionData: true };

			await service.processExecutions(executions, options);

			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledTimes(1);
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(2);
		});
	});

	describe('keepOriginal mode', () => {
		it('clones only executions that need redaction, preserving original references for others', async () => {
			const noneExecution = makeExecution({
				policy: 'none',
				mode: 'trigger',
				workflowId: 'wf-none',
			});
			const allExecution = makeExecution({
				policy: 'all',
				mode: 'trigger',
				workflowId: 'wf-all',
			});
			const nonManualManual = makeExecution({
				policy: 'non-manual',
				mode: 'manual',
				workflowId: 'wf-nm',
			});

			// FullItemRedactionStrategy.requiresRedaction always returns true when in the pipeline
			fullItemRedactionStrategy.requiresRedaction.mockReturnValue(true);

			const executions = [noneExecution, allExecution, nonManualManual];
			const options: ExecutionRedactionOptions = { user: mockUser, keepOriginal: true };

			await service.processExecutions(executions, options);

			// policy=none → FullItemRedaction not in pipeline → no requiresRedaction=true → same reference
			expect(executions[0]).toBe(noneExecution);

			// policy=all → FullItemRedaction in pipeline → requiresRedaction=true → cloned
			expect(executions[1]).not.toBe(allExecution);

			// policy=non-manual + mode=manual → FullItemRedaction not in pipeline → same reference
			expect(executions[2]).toBe(nonManualManual);
		});
	});

	describe('FullItemRedactionStrategy inclusion', () => {
		it('is included when redactExecutionData === true (regardless of policy)', async () => {
			const execution = makeExecution({ policy: 'none', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser, redactExecutionData: true });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('is included when policy is "all" and mode is manual', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'manual' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('is included when policy is "all" and mode is trigger', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('is included when policy is "non-manual" and mode is trigger', async () => {
			const execution = makeExecution({ policy: 'non-manual', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('is included when policy is "non-manual" and mode is webhook', async () => {
			const execution = makeExecution({ policy: 'non-manual', mode: 'webhook' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('is NOT included when policy is "none"', async () => {
			const execution = makeExecution({ policy: 'none', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('is NOT included when policy is "non-manual" and mode is manual', async () => {
			const execution = makeExecution({ policy: 'non-manual', mode: 'manual' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('is NOT included on reveal path (redactExecutionData === false)', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser, redactExecutionData: false });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});
	});

	describe('context passed to strategies', () => {
		it('passes redactExecutionData from options', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser, redactExecutionData: true });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.redactExecutionData).toBe(true);
		});

		it('passes userCanReveal: true when user has permission', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(true);
		});

		it('passes userCanReveal: false when user lacks permission', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(false);
		});
	});

	describe('reveal path (redactExecutionData === false)', () => {
		it('throws ScopeForbiddenError with structured error when neither policy nor user allows reveal', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			const error: ScopeForbiddenError = await service
				.processExecution(execution, { user: mockUser, redactExecutionData: false })
				.catch((e) => e);

			expect(error).toBeInstanceOf(ScopeForbiddenError);
			expect(error.httpStatusCode).toBe(403);
			expect(error.meta.errorCode).toBe('EXECUTION_REVEAL_FORBIDDEN');
			expect(error.meta.requiredScope).toBe('execution:reveal');
			expect(error.hint).toBeDefined();
		});

		it('does not throw when policy allows reveal (policy=none)', async () => {
			const execution = makeExecution({ policy: 'none', mode: 'trigger' });
			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).resolves.toBeDefined();
		});

		it('does not throw when policy allows reveal (policy=non-manual, mode=manual)', async () => {
			const execution = makeExecution({ policy: 'non-manual', mode: 'manual' });
			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).resolves.toBeDefined();
		});

		it('does not throw when user has reveal permission', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).resolves.toBeDefined();
		});

		it('emits execution-data-revealed when user is allowed to reveal', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });

			await service.processExecution(execution, {
				user: mockUser,
				redactExecutionData: false,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
			});

			expect(eventService.emit).toHaveBeenCalledWith('execution-data-revealed', {
				user: mockUser,
				executionId: execution.id,
				workflowId: execution.workflowId,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
				redactionPolicy: 'all',
			});
		});

		it('emits execution-data-reveal-failure when user is forbidden', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });

			await expect(
				service.processExecution(execution, {
					user: mockUser,
					redactExecutionData: false,
					ipAddress: '1.2.3.4',
					userAgent: 'TestAgent/1.0',
				}),
			).rejects.toThrow(ScopeForbiddenError);

			expect(eventService.emit).toHaveBeenCalledWith('execution-data-reveal-failure', {
				user: mockUser,
				executionId: execution.id,
				workflowId: execution.workflowId,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
				redactionPolicy: 'all',
				rejectionReason: 'User lacks execution:reveal scope for this workflow',
			});
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'execution-data-revealed',
				expect.anything(),
			);
		});

		it('does not call DB and does not throw when all executions pass policyAllowsReveal', async () => {
			const executions = [
				makeExecution({ policy: 'none', mode: 'trigger' }),
				makeExecution({ policy: 'non-manual', mode: 'manual' }),
			];
			const options: ExecutionRedactionOptions = { user: mockUser, redactExecutionData: false };

			await expect(service.processExecutions(executions, options)).resolves.toBeUndefined();
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('throws ScopeForbiddenError if any execution in batch is not allowed and emits reveal-failure event', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['wf-1']));

			const executions = [
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-1' }),
				makeExecution({ policy: 'all', mode: 'trigger', workflowId: 'wf-2' }),
			];
			const options: ExecutionRedactionOptions = {
				user: mockUser,
				redactExecutionData: false,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
			};

			await expect(service.processExecutions(executions, options)).rejects.toThrow(
				ScopeForbiddenError,
			);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledTimes(1);

			expect(eventService.emit).toHaveBeenCalledWith('execution-data-reveal-failure', {
				user: mockUser,
				executionId: executions[1].id,
				workflowId: 'wf-2',
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
				redactionPolicy: 'all',
				rejectionReason: 'User lacks execution:reveal scope for this workflow',
			});
		});
	});

	describe('login id on the reveal events', () => {
		const revealOptions = (loginId?: string): ExecutionRedactionOptions => ({
			user: mockUser,
			redactExecutionData: false,
			ctx: loginId ? { security: mock<SecurityContext>({ subIdentityId: loginId }) } : undefined,
		});

		const emittedPayload = (eventName: string) =>
			eventService.emit.mock.calls.find(([name]) => name === eventName)?.[1];

		it('passes the login id to execution-data-revealed', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);

			await service.processExecution(
				makeExecution({ policy: 'all', mode: 'trigger' }),
				revealOptions('login-1'),
			);

			expect(emittedPayload('execution-data-revealed')).toMatchObject({ loginId: 'login-1' });
		});

		it('passes the login id to execution-data-reveal-failure when the scope is missing', async () => {
			await expect(
				service.processExecution(
					makeExecution({ policy: 'all', mode: 'trigger' }),
					revealOptions('login-1'),
				),
			).rejects.toThrow(ScopeForbiddenError);

			expect(emittedPayload('execution-data-reveal-failure')).toMatchObject({
				loginId: 'login-1',
			});
		});

		it('passes the login id to execution-data-reveal-failure for a private-credential execution', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: 'another-user-id',
			});

			await expect(service.processExecution(execution, revealOptions('login-1'))).rejects.toThrow(
				ForbiddenError,
			);

			expect(emittedPayload('execution-data-reveal-failure')).toMatchObject({
				loginId: 'login-1',
			});
		});

		it('passes the login id to execution-data-reveal-failure for an unusable credential', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'trigger',
				nodes: [nodeWithCredential('cred-1')],
			});

			await expect(service.processExecution(execution, revealOptions('login-1'))).rejects.toThrow(
				ForbiddenError,
			);

			expect(emittedPayload('execution-data-reveal-failure')).toMatchObject({
				loginId: 'login-1',
			});
		});

		it('emits no login id without an operation context', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);

			await service.processExecution(
				makeExecution({ policy: 'all', mode: 'trigger' }),
				revealOptions(),
			);

			expect(emittedPayload('execution-data-revealed')).toMatchObject({ loginId: undefined });
		});
	});

	describe('DB call optimisation', () => {
		it('does not call findWorkflowIdsWithScopeForUser when policyAllowsReveal (policy=none)', async () => {
			const execution = makeExecution({ policy: 'none', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('does not call findWorkflowIdsWithScopeForUser when policyAllowsReveal (policy=non-manual, mode=manual)', async () => {
			const execution = makeExecution({ policy: 'non-manual', mode: 'manual' });
			await service.processExecution(execution, { user: mockUser });
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('calls findWorkflowIdsWithScopeForUser once when policy does not inherently allow reveal', async () => {
			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledTimes(1);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
				['workflow-123'],
				mockUser,
				['execution:reveal'],
			);
		});
	});

	describe('policy resolution precedence', () => {
		it('prefers runtimeData policy over workflow settings (runtime=none overrides settings=all)', async () => {
			const execution = makeExecution({
				policy: 'none',
				workflowSettingsPolicy: 'all',
				mode: 'trigger',
			});
			await service.processExecution(execution, { user: mockUser });
			// runtimeData policy=none → no item clearing despite workflow settings=all
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('falls back to workflow settings when runtimeData is missing', async () => {
			const execution = makeExecution({
				withRuntimeData: false,
				workflowSettingsPolicy: 'all',
				mode: 'trigger',
			});
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('defaults to none when both runtimeData and workflow settings are missing', async () => {
			const execution = makeExecution({ withRuntimeData: false, mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('clears items for a production execution when V2 snapshot redacts production', async () => {
			const execution = makeExecution({
				channels: { production: true, manual: false },
				mode: 'trigger',
			});
			await service.processExecution(execution, { user: mockUser });
			// production channel on + non-manual mode → reconstructs 'non-manual' → clears
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('does not clear a manual execution when V2 snapshot redacts production only', async () => {
			const execution = makeExecution({
				channels: { production: true, manual: false },
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });
			// 'non-manual' policy exempts manual executions
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('clears a manual execution when V2 snapshot redacts both channels', async () => {
			const execution = makeExecution({
				channels: { production: true, manual: true },
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });
			// reconstructs 'all' → clears regardless of mode
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('does not clear when V2 snapshot redacts neither channel', async () => {
			const execution = makeExecution({
				channels: { production: false, manual: false },
				mode: 'trigger',
			});
			await service.processExecution(execution, { user: mockUser });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});
	});

	describe('oversized execution read without run data', () => {
		const makeOversized = (
			overrides: Parameters<typeof makeExecution>[0] = {},
		): RedactableExecution => {
			const execution = makeExecution({ withRuntimeData: false, mode: 'trigger', ...overrides });
			execution.dataTooLargeToDisplay = true;
			execution.customData = { chatInput: 'hello' };
			return execution;
		};

		it('redacts when the instance floor enforces the execution mode', async () => {
			instanceRedactionEnforcementService.get.mockResolvedValue('production');

			await service.processExecution(makeOversized(), { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('redacts when the current workflow settings redact the execution mode', async () => {
			workflowRepository.findSettings.mockResolvedValue({ redactionPolicy: 'all' });

			await service.processExecution(makeOversized(), { user: mockUser });

			expect(workflowRepository.findSettings).toHaveBeenCalledWith('workflow-123');
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('redacts when the stored workflow settings redact the execution mode', async () => {
			await service.processExecution(makeOversized({ workflowSettingsPolicy: 'non-manual' }), {
				user: mockUser,
			});

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('does not redact when no setting redacts the execution mode', async () => {
			instanceRedactionEnforcementService.get.mockResolvedValue('production');

			await service.processExecution(makeOversized({ mode: 'manual' }), { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it.each([
			{ mode: 'trigger' as const, redacted: false },
			{ mode: 'manual' as const, redacted: true },
		])(
			'keeps a legacy manual-only setting for a $mode execution (redacted: $redacted)',
			async ({ mode, redacted }) => {
				workflowRepository.findSettings.mockResolvedValue({ redactionPolicy: 'manual-only' });

				await service.processExecution(makeOversized({ mode }), { user: mockUser });

				expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(redacted ? 1 : 0);
			},
		);

		it.each(['fs', 's3'])(
			'redacts a %s-stored execution when no setting redacts it',
			async (storedAt) => {
				const execution = makeOversized({ mode: 'manual' });
				execution.storedAt = storedAt;

				await service.processExecution(execution, { user: mockUser });

				expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			},
		);

		it('does not redact a db-stored execution when no setting redacts it', async () => {
			const execution = makeOversized({ mode: 'manual' });
			execution.storedAt = 'db';

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('uses the runtime snapshot when it is present', async () => {
			instanceRedactionEnforcementService.get.mockResolvedValue('all');
			const execution = makeExecution({ policy: 'none', mode: 'trigger' });
			execution.dataTooLargeToDisplay = true;

			await service.processExecution(execution, { user: mockUser });

			expect(instanceRedactionEnforcementService.get).not.toHaveBeenCalled();
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('does not read the floor for an execution with its run data', async () => {
			instanceRedactionEnforcementService.get.mockResolvedValue('all');

			await service.processExecution(makeExecution({ withRuntimeData: false, mode: 'trigger' }), {
				user: mockUser,
			});

			expect(instanceRedactionEnforcementService.get).not.toHaveBeenCalled();
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('does not read the floor or the workflow when redaction is not licensed', async () => {
			licenseState.isDataRedactionLicensed.mockReturnValue(false);

			await service.processExecution(makeOversized(), { user: mockUser });

			expect(instanceRedactionEnforcementService.get).not.toHaveBeenCalled();
			expect(workflowRepository.findSettings).not.toHaveBeenCalled();
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});
	});

	describe('license enforcement', () => {
		it('should treat policy as none when data-redaction license is missing', async () => {
			licenseState.isDataRedactionLicensed.mockReturnValue(false);

			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('should apply policy when data-redaction license is present', async () => {
			licenseState.isDataRedactionLicensed.mockReturnValue(true);

			const execution = makeExecution({ policy: 'all', mode: 'trigger' });
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});
	});

	describe('dynamic credentials forced redaction', () => {
		it('includes FullItemRedactionStrategy even when policy is none', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('passes userCanReveal: false regardless of permissions', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(false);
		});

		it('passes enforceDynCredRedaction: true in context so strategy sets correct reason', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceDynCredRedaction).toBe(true);
		});

		it('throws ForbiddenError on reveal path', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toThrow(ForbiddenError);
		});

		it('emits execution-data-reveal-failure before the ForbiddenError on the reveal path', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: 'another-user-id',
			});

			await expect(
				service.processExecution(execution, {
					user: mockUser,
					redactExecutionData: false,
					ipAddress: '1.2.3.4',
					userAgent: 'TestAgent/1.0',
				}),
			).rejects.toThrow(ForbiddenError);

			expect(eventService.emit).toHaveBeenCalledWith('execution-data-reveal-failure', {
				user: mockUser,
				executionId: execution.id,
				workflowId: execution.workflowId,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
				redactionPolicy: 'none',
				rejectionReason: 'Not the executing user of a private-credential execution',
			});
		});

		it('does not force-redact when execution has no dynamic credentials', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: false,
			});
			await service.processExecution(execution, { user: mockUser });

			// policy=none, no dynamic creds → no FullItemRedactionStrategy
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('detects dynamic credentials when a runData node array holds a null slot', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});
			// runData arrays can contain null placeholder slots at runtime.
			execution.data.resultData.runData = {
				SomeNode: [
					null,
					{ startTime: 0, executionTime: 0, usedDynamicCredentials: true } as ITaskData,
				] as unknown as ITaskData[],
			};

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('scrubs runtimeData.credentials from the execution data', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
			});

			// Verify credentials exist before processing
			expect(execution.data.executionData?.runtimeData?.credentials).toBe(
				'encrypted-credential-context',
			);

			await service.processExecution(execution, { user: mockUser });

			// Credentials must be scrubbed from the response
			expect(execution.data.executionData?.runtimeData?.credentials).toBeUndefined();
		});
	});

	describe('dynamic credentials owner access', () => {
		it('skips force redaction when requesting user ran the execution', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: mockUser.id,
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('still force-redacts when a different user requested the data', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: 'another-user-id',
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('still force-redacts when the execution has no recorded executing user', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: null,
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('allows the executing user to reveal their own data', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: mockUser.id,
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).resolves.toBeDefined();
		});

		it('rejects reveal for a different user even with execution:reveal scope', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: 'another-user-id',
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toThrow(ForbiddenError);
		});

		it('rejects reveal when no executing user is recorded, regardless of scope', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: null,
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toThrow(ForbiddenError);
		});

		it('still scrubs runtimeData.credentials when the owner views their data', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				withDynamicCredentials: true,
				executedByUserId: mockUser.id,
			});

			expect(execution.data.executionData?.runtimeData?.credentials).toBe(
				'encrypted-credential-context',
			);

			await service.processExecution(execution, { user: mockUser });

			expect(execution.data.executionData?.runtimeData?.credentials).toBeUndefined();
		});
	});

	describe('dynamic credentials from context flag (failed/partial run)', () => {
		it('force-redacts a run that used no runData flag but references a private credential', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				usesDynamicCredentials: true,
			});

			// No runData node ran, so the per-node flag is absent.
			expect(execution.data.resultData.runData).toEqual({});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceDynCredRedaction).toBe(true);
			expect(context.userCanReveal).toBe(false);
		});

		it('lets the executing user reveal their own failed run', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				usesDynamicCredentials: true,
				executedByUserId: mockUser.id,
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('rejects reveal for a different user even with execution:reveal scope', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				usesDynamicCredentials: true,
				executedByUserId: 'another-user-id',
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toThrow(ForbiddenError);
		});

		it('leaves a run with no private credential and no flag unchanged', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				usesDynamicCredentials: false,
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});
	});

	describe('sub-workflow redaction', () => {
		const NO_CHANNELS = { production: false, manual: false };
		const BOTH_CHANNELS = { production: true, manual: true };
		const PRODUCTION_ONLY = { production: true, manual: false };

		it('redacts an execution whose sub-workflow reported a channel that covers its mode', async () => {
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.redactedBySubWorkflow).toBe(true);
			expect(context.userCanReveal).toBe(false);
		});

		it('does not redact a manual execution when the sub-workflow reported production only', async () => {
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: PRODUCTION_ONLY,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('redacts a production execution when the sub-workflow reported production only', async () => {
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: PRODUCTION_ONLY,
				mode: 'trigger',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.redactedBySubWorkflow).toBe(true);
		});

		it('attributes the redaction to the workflow when its own policy already redacts the mode', async () => {
			const execution = makeExecution({
				channels: BOTH_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.redactedBySubWorkflow).toBe(false);
		});

		it('combines the channels with a V1 snapshot', async () => {
			const execution = makeExecution({
				policy: 'non-manual',
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.redactedBySubWorkflow).toBe(true);
		});

		it('combines the channels with the workflow-setting fallback', async () => {
			const execution = makeExecution({
				withRuntimeData: false,
				workflowSettingsPolicy: 'none',
				subWorkflowRedaction: PRODUCTION_ONLY,
				mode: 'webhook',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('ignores the channels when the data-redaction license is missing', async () => {
			licenseState.isDataRedactionLicensed.mockReturnValue(false);
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		// Escalated redaction follows the policy rule: `execution:reveal` on the calling
		// workflow allows reveal.
		it('lets a user with execution:reveal on the workflow reveal', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).resolves.toBe(execution);
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('advertises canReveal to a user with execution:reveal on the workflow', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(true);
		});

		it('rejects reveal for a user without execution:reveal on the workflow', async () => {
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				mode: 'manual',
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toBeInstanceOf(ScopeForbiddenError);
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-reveal-failure',
				expect.objectContaining({ redactionPolicy: 'all' }),
			);
		});

		it('keeps the dynamic-credentials rule ahead of the sub-workflow redaction', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = makeExecution({
				channels: NO_CHANNELS,
				subWorkflowRedaction: BOTH_CHANNELS,
				withDynamicCredentials: true,
				mode: 'manual',
			});
			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceDynCredRedaction).toBe(true);
			// The execution:reveal scope does not bypass the dynamic-credentials rule.
			expect(context.userCanReveal).toBe(false);
		});

		it.each([
			[PRODUCTION_ONLY, 'manual' as const],
			[PRODUCTION_ONLY, 'trigger' as const],
			[BOTH_CHANNELS, 'manual' as const],
			[BOTH_CHANNELS, 'webhook' as const],
		])('channels %j mode %s: console gate matches data pipeline', async (reported, mode) => {
			const redaction = { version: 2 as const, ...NO_CHANNELS };
			const execution = makeExecution({
				mode,
				channels: NO_CHANNELS,
				subWorkflowRedaction: reported,
			});

			await service.processExecutions([execution], { user: mockUser });
			const dataPipelineRedacts = fullItemRedactionStrategy.apply.mock.calls.length > 0;

			expect(shouldRedactExecutionOutput(redaction, undefined, mode, reported)).toBe(
				dataPipelineRedacts,
			);
		});
	});

	describe('console-gate equivalence', () => {
		// The console gate (shouldRedactExecutionOutput) and the execution-data
		// pipeline resolve the same snapshot independently; this pins them to
		// identical answers for every snapshot/mode combination (no dynamic
		// credentials, no reveal scope — the concerns the console gate lacks).
		it.each([
			[{ version: 2 as const, production: true, manual: true }, 'manual' as const],
			[{ version: 2 as const, production: true, manual: true }, 'trigger' as const],
			[{ version: 2 as const, production: true, manual: false }, 'manual' as const],
			[{ version: 2 as const, production: true, manual: false }, 'webhook' as const],
			[{ version: 2 as const, production: false, manual: false }, 'manual' as const],
			[{ version: 2 as const, production: false, manual: false }, 'trigger' as const],
			[{ version: 2 as const, production: false, manual: true }, 'manual' as const],
			[{ version: 2 as const, production: false, manual: true }, 'trigger' as const],
			[{ version: 1 as const, policy: 'all' as const }, 'manual' as const],
			[{ version: 1 as const, policy: 'non-manual' as const }, 'manual' as const],
			[{ version: 1 as const, policy: 'non-manual' as const }, 'trigger' as const],
			[{ version: 1 as const, policy: 'none' as const }, 'trigger' as const],
		])('snapshot %j mode %s: console gate matches data pipeline', async (redaction, mode) => {
			const execution = makeExecution(
				redaction.version === 2
					? { mode, channels: { production: redaction.production, manual: redaction.manual } }
					: { mode, policy: redaction.policy },
			);

			await service.processExecutions([execution], { user: mockUser });
			const dataPipelineRedacts = fullItemRedactionStrategy.apply.mock.calls.length > 0;

			expect(shouldRedactExecutionOutput(redaction, undefined, mode)).toBe(dataPipelineRedacts);
		});
	});

	describe('credential usability redaction', () => {
		it('force-redacts when the viewer cannot use a credential the workflow references', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1')],
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceCredentialUsabilityRedaction).toBe(true);
			expect(context.userCanReveal).toBe(false);
		});

		it('passes on only the credentials of this execution that the viewer cannot use', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1'), nodeWithCredential('cred-2')],
			});

			await service.processExecution(execution, { user: mockUser });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.inaccessibleCredentialIds).toEqual(['cred-1']);
		});

		describe('a sub-workflow credential', () => {
			// The parent's own nodes reference no credential; its Execute Workflow task
			// carries the credentials the sub-workflow run reported.
			const callNode = (
				name: string,
				type: string,
				parameters: INode['parameters'] = {},
			): INode => ({ id: name, name, type, typeVersion: 1, position: [0, 0], parameters });
			const parentCallingSubWorkflow = () => {
				const execution = makeExecution({
					policy: 'none',
					mode: 'manual',
					nodes: [callNode('Execute Workflow', 'n8n-nodes-base.executeWorkflow')],
				});
				execution.data.resultData.runData = {
					'Execute Workflow': [
						{ startTime: 0, executionTime: 0, usedCredentialIds: ['cred-1'] } as ITaskData,
					],
				};
				return execution;
			};

			it('force-redacts the parent when the viewer cannot use it', async () => {
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: ['cred-1'],
					deleted: [],
				});

				await service.processExecution(parentCallingSubWorkflow(), { user: mockUser });

				expect(
					credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
				).toHaveBeenCalledWith(mockUser, ['cred-1'], {
					ignoreGlobalUseScope: true,
					excludeSeeOnlyRoles: false,
				});
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceCredentialUsabilityRedaction).toBe(true);
				expect(context.userCanReveal).toBe(false);
			});

			it('does not redact the parent when a team project owns the credential', async () => {
				credentialsPermissionChecker.findTeamOwnedCredentialIds.mockResolvedValue(
					new Set(['cred-1']),
				);
				// The viewer cannot use the credential themselves.
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: ['cred-1'],
					deleted: [],
				});

				await service.processExecution(parentCallingSubWorkflow(), { user: mockUser });

				expect(credentialsPermissionChecker.findTeamOwnedCredentialIds).toHaveBeenCalledWith([
					'cred-1',
				]);
				expect(
					credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
				).not.toHaveBeenCalled();
				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});

			it('still checks a credential of an own node that a team project owns', async () => {
				credentialsPermissionChecker.findTeamOwnedCredentialIds.mockResolvedValue(
					new Set(['cred-1']),
				);
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: ['cred-1'],
					deleted: [],
				});
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [nodeWithCredential('cred-1')];

				await service.processExecution(execution, { user: mockUser });

				expect(credentialsPermissionChecker.findTeamOwnedCredentialIds).toHaveBeenCalledWith([]);
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceCredentialUsabilityRedaction).toBe(true);
			});

			const expectNoExemption = async (execution: RedactableExecution) => {
				credentialsPermissionChecker.findTeamOwnedCredentialIds.mockResolvedValue(
					new Set(['cred-1']),
				);
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: ['cred-1'],
					deleted: [],
				});

				await service.processExecution(execution, { user: mockUser });

				expect(credentialsPermissionChecker.findTeamOwnedCredentialIds).toHaveBeenCalledWith([]);
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceCredentialUsabilityRedaction).toBe(true);
			};

			it.each([
				['n8n-nodes-base.executeWorkflow'],
				['@n8n/n8n-nodes-langchain.toolWorkflow'],
				['@n8n/n8n-nodes-langchain.retrieverWorkflow'],
			])('does not exempt a credential that an inline sub-workflow reported (%s)', async (type) => {
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [
					callNode('Execute Workflow', type, { source: 'parameter', workflowJson: '{}' }),
				];

				await expectNoExemption(execution);
			});

			it('checks what an inline sub-workflow reported with own access, also in an own workflow', async () => {
				credentialsPermissionChecker.usesAnyCredentialInOwnWorkflow.mockResolvedValueOnce(true);
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [
					callNode('Execute Workflow', 'n8n-nodes-base.executeWorkflow', { source: 'parameter' }),
				];

				await service.processExecution(execution, { user: mockUser });

				expect(
					credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
				).toHaveBeenCalledTimes(1);
				expect(
					credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
				).toHaveBeenCalledWith(mockUser, ['cred-1'], {
					ignoreGlobalUseScope: true,
					excludeSeeOnlyRoles: false,
				});
			});

			it('does not exempt a credential when an expression sets the source', async () => {
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [
					callNode('Execute Workflow', 'n8n-nodes-base.executeWorkflow', {
						source: "={{ 'parameter' }}",
					}),
				];

				await expectNoExemption(execution);
			});

			it('does not exempt a credential that an inline sub-workflow also reported', async () => {
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes.push(
					callNode('Inline', 'n8n-nodes-base.executeWorkflow', { source: 'parameter' }),
				);
				execution.data.resultData.runData.Inline = [
					{ startTime: 0, executionTime: 0, usedCredentialIds: ['cred-1'] } as ITaskData,
				];

				await expectNoExemption(execution);
			});

			it('does not exempt a credential of a calling node that the workflow does not have', async () => {
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [];

				await expectNoExemption(execution);
			});

			it('exempts a credential of a stored workflow tool that an AI Agent also carries', async () => {
				credentialsPermissionChecker.findTeamOwnedCredentialIds.mockResolvedValue(
					new Set(['cred-1']),
				);
				const execution = parentCallingSubWorkflow();
				execution.workflowData.nodes = [
					callNode('Agent', '@n8n/n8n-nodes-langchain.agent'),
					callNode('Tool', '@n8n/n8n-nodes-langchain.toolWorkflow', { source: 'database' }),
				];
				execution.data.resultData.runData = {
					Agent: [{ startTime: 0, executionTime: 0, usedCredentialIds: ['cred-1'] } as ITaskData],
					Tool: [{ startTime: 0, executionTime: 0, usedCredentialIds: ['cred-1'] } as ITaskData],
				};

				await service.processExecution(execution, { user: mockUser });

				expect(credentialsPermissionChecker.findTeamOwnedCredentialIds).toHaveBeenCalledWith([
					'cred-1',
				]);
				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});

			it('does not redact the parent for a viewer who can use it', async () => {
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: [],
					deleted: [],
				});

				await service.processExecution(parentCallingSubWorkflow(), { user: mockUser });

				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});
		});

		it('does not force-redact when the viewer can use every referenced credential', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1')],
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('throws ForbiddenError on the reveal path regardless of execution:reveal scope', async () => {
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1')],
			});

			await expect(
				service.processExecution(execution, { user: mockUser, redactExecutionData: false }),
			).rejects.toThrow(ForbiddenError);
		});

		it('emits execution-data-reveal-failure before the ForbiddenError on the reveal path', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1')],
			});

			await expect(
				service.processExecution(execution, {
					user: mockUser,
					redactExecutionData: false,
					ipAddress: '1.2.3.4',
					userAgent: 'TestAgent/1.0',
				}),
			).rejects.toThrow(ForbiddenError);

			expect(eventService.emit).toHaveBeenCalledWith('execution-data-reveal-failure', {
				user: mockUser,
				executionId: execution.id,
				workflowId: execution.workflowId,
				ipAddress: '1.2.3.4',
				userAgent: 'TestAgent/1.0',
				redactionPolicy: 'none',
				rejectionReason: 'User cannot use a credential referenced by this execution',
			});
		});

		it('does not call the DB when no execution references a credential', async () => {
			const execution = makeExecution({ policy: 'none', mode: 'manual' });

			await service.processExecution(execution, { user: mockUser });

			expect(
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
			).not.toHaveBeenCalled();
		});

		it('skips a disabled node and a credential slot without an id', async () => {
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [
					nodeWithCredential('cred-1', { disabled: true }),
					{
						id: 'node-2',
						name: 'NoIdNode',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
						credentials: { someCredential: { name: 'x' } },
					} as unknown as INode,
				],
			});

			await service.processExecution(execution, { user: mockUser });

			expect(
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
			).not.toHaveBeenCalled();
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('batches the credential-usability check across executions into a single call', async () => {
			const executions = [
				makeExecution({
					policy: 'none',
					mode: 'manual',
					workflowId: 'wf-1',
					nodes: [nodeWithCredential('cred-1')],
				}),
				makeExecution({
					policy: 'none',
					mode: 'manual',
					workflowId: 'wf-2',
					nodes: [nodeWithCredential('cred-2')],
				}),
			];

			await service.processExecutions(executions, { user: mockUser });

			expect(
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
			).toHaveBeenCalledTimes(1);
			const [, calledIds, options] =
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mock.calls[0];
			expect(new Set(calledIds)).toEqual(new Set(['cred-1', 'cred-2']));
			expect(options).toEqual({ ignoreGlobalUseScope: true, excludeSeeOnlyRoles: false });
		});

		it('asks for the viewer’s personal access, not an instance-wide scope, even for an owner', async () => {
			// mockUser carries role: 'global:owner', which would normally hold a global
			// `credential:use` scope. Redaction must still ask the real question — does
			// this specific viewer have personal access to this specific credential —
			// so an instance owner is redacted the same as anyone else without a grant.
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [nodeWithCredential('cred-1')],
			});

			await service.processExecution(execution, { user: mockUser });

			expect(
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser,
			).toHaveBeenCalledWith(mockUser, ['cred-1'], {
				ignoreGlobalUseScope: true,
				excludeSeeOnlyRoles: false,
			});
			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});

		it('only force-redacts the execution referencing the inaccessible credential', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-1'],
				deleted: [],
			});
			const executions = [
				makeExecution({
					policy: 'none',
					mode: 'manual',
					workflowId: 'wf-1',
					nodes: [nodeWithCredential('cred-1')],
				}),
				makeExecution({
					policy: 'none',
					mode: 'manual',
					workflowId: 'wf-2',
					nodes: [nodeWithCredential('cred-2')],
				}),
			];

			await service.processExecutions(executions, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [redactedExecution] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(redactedExecution.workflowId).toBe('wf-1');
		});

		it('force-redacts an execution referencing one usable and one unusable credential', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-2'],
				deleted: [],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [
					nodeWithCredential('cred-1', { id: 'node-1', name: 'UsableNode' }),
					nodeWithCredential('cred-2', { id: 'node-2', name: 'UnusableNode' }),
				],
			});

			await service.processExecution(execution, { user: mockUser });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
		});
	});

	describe('deleted credential redaction', () => {
		const userWithScopes = (...scopes: string[]) =>
			({
				...mockUser,
				id: 'scoped-user',
				role: { slug: 'custom:role', scopes: scopes.map((slug) => ({ slug })) },
			}) as unknown as User;
		const admin = userWithScopes('credential:share');
		const member = userWithScopes();

		const deleted = (...ids: string[]) =>
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: [],
				deleted: ids,
			});

		const executionUsing = (credentialId: string) =>
			makeExecution({ policy: 'none', mode: 'manual', nodes: [nodeWithCredential(credentialId)] });

		it('redacts by default, even without a redaction policy', async () => {
			deleted('cred-1');

			await service.processExecution(executionUsing('cred-1'), { user: member });

			expect(fullItemRedactionStrategy.apply).toHaveBeenCalledTimes(1);
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceDeletedCredentialRedaction).toBe(true);
			expect(context.enforceCredentialUsabilityRedaction).toBe(false);
		});

		it('shows it to a user with the credential:share scope when no redaction policy applies', async () => {
			deleted('cred-1');

			await service.processExecution(executionUsing('cred-1'), { user: admin });

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('shows it to a user with the credential:share scope without the data-redaction license', async () => {
			deleted('cred-1');
			licenseState.isDataRedactionLicensed.mockReturnValue(false);

			await service.processExecution(
				makeExecution({ policy: 'all', mode: 'trigger', nodes: [nodeWithCredential('cred-1')] }),
				{ user: admin },
			);

			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('lets a user with the credential:share scope reveal it', async () => {
			deleted('cred-1');

			await service.processExecution(executionUsing('cred-1'), {
				user: admin,
				redactExecutionData: false,
			});
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-revealed',
				expect.objectContaining({ user: admin }),
			);
		});

		it('does not let a user without the scope reveal it', async () => {
			deleted('cred-1');
			// The execution:reveal scope on the workflow is not enough on its own.
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);

			await service.processExecution(executionUsing('cred-1'), { user: member });
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(false);

			await expect(
				service.processExecution(executionUsing('cred-1'), {
					user: member,
					redactExecutionData: false,
				}),
			).rejects.toThrow(ForbiddenError);
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-reveal-failure',
				expect.objectContaining({
					rejectionReason: 'User cannot reveal an execution that used a deleted credential',
				}),
			);
		});

		it('lets a user with both scopes reveal it when a redaction policy applies', async () => {
			deleted('cred-1');
			workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
				new Set(['workflow-123']),
			);
			const execution = () =>
				makeExecution({ policy: 'all', mode: 'trigger', nodes: [nodeWithCredential('cred-1')] });

			await service.processExecution(execution(), { user: admin });
			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(true);

			fullItemRedactionStrategy.apply.mockClear();
			await service.processExecution(execution(), { user: admin, redactExecutionData: false });
			expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
		});

		it('still requires execution:reveal when a redaction policy applies', async () => {
			deleted('cred-1');
			const execution = makeExecution({
				policy: 'all',
				mode: 'trigger',
				nodes: [nodeWithCredential('cred-1')],
			});

			await service.processExecution(execution, { user: admin });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.userCanReveal).toBe(false);
		});

		it('redacts a parent execution whose sub-workflow used a deleted credential', async () => {
			deleted('cred-1');
			const execution = makeExecution({ policy: 'none', mode: 'manual', nodes: [] });
			execution.data.resultData.runData = {
				'Execute Workflow': [
					{ startTime: 0, executionTime: 0, usedCredentialIds: ['cred-1'] } as ITaskData,
				],
			};

			await service.processExecution(execution, { user: member });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceDeletedCredentialRedaction).toBe(true);
			expect(context.userCanReveal).toBe(false);
		});

		it('keeps an existing credential the viewer cannot use as the reason', async () => {
			credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
				inaccessible: ['cred-2'],
				deleted: ['cred-1'],
			});
			const execution = makeExecution({
				policy: 'none',
				mode: 'manual',
				nodes: [
					nodeWithCredential('cred-1', { id: 'node-1', name: 'DeletedNode' }),
					nodeWithCredential('cred-2', { id: 'node-2', name: 'InaccessibleNode' }),
				],
			});

			await service.processExecution(execution, { user: admin });

			const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
			expect(context.enforceCredentialUsabilityRedaction).toBe(true);
			expect(context.enforceDeletedCredentialRedaction).toBe(false);
			expect(context.inaccessibleCredentialIds).toEqual(['cred-2']);
			expect(context.userCanReveal).toBe(false);
		});

		describe('in a workflow of a personal project', () => {
			const inPersonalProjectOf = (ownerId: string) => {
				ownershipService.getWorkflowProjectCached.mockResolvedValue(
					mock<Project>({ id: 'personal-project', type: 'personal' }),
				);
				ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(
					mock<User>({ id: ownerId }),
				);
			};

			it('does not redact it for the owner of the personal project', async () => {
				deleted('cred-1');
				inPersonalProjectOf(member.id);

				await service.processExecution(executionUsing('cred-1'), { user: member });
				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();

				await expect(
					service.processExecution(executionUsing('cred-1'), {
						user: member,
						redactExecutionData: false,
					}),
				).resolves.toBeDefined();
			});

			it('does not let another user without the scope reveal it', async () => {
				deleted('cred-1');
				inPersonalProjectOf('another-user-id');

				await service.processExecution(executionUsing('cred-1'), { user: member });
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.userCanReveal).toBe(false);

				await expect(
					service.processExecution(executionUsing('cred-1'), {
						user: member,
						redactExecutionData: false,
					}),
				).rejects.toThrow(ForbiddenError);
			});

			it('does not redact it for an owner of the personal project who also has the scope', async () => {
				deleted('cred-1');
				inPersonalProjectOf(admin.id);

				await service.processExecution(executionUsing('cred-1'), { user: admin });

				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});

			it('still applies a redaction policy for the owner of the personal project', async () => {
				deleted('cred-1');
				inPersonalProjectOf(member.id);
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
					new Set(['workflow-123']),
				);

				await service.processExecution(
					makeExecution({ policy: 'all', mode: 'trigger', nodes: [nodeWithCredential('cred-1')] }),
					{ user: member },
				);

				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDeletedCredentialRedaction).toBe(false);
				expect(context.userCanReveal).toBe(true);
			});
		});

		it('does not look up the project when no credential was deleted', async () => {
			await service.processExecution(executionUsing('cred-1'), { user: member });

			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
		});

		describe('with the access recorded at deletion', () => {
			const recorded = (usable: boolean) =>
				credentialsPermissionChecker.findDeletedCredentialAccessForUser.mockResolvedValue({
					recorded: new Set(['cred-1']),
					usable: new Set(usable ? ['cred-1'] : []),
				});

			it('does not redact it for a user who could use the credential', async () => {
				deleted('cred-1');
				recorded(true);

				await service.processExecution(executionUsing('cred-1'), { user: member });

				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});

			it('asks for the access of the deleted credentials only, with the live options', async () => {
				credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser.mockResolvedValue({
					inaccessible: ['cred-2'],
					deleted: ['cred-1'],
				});
				recorded(true);
				const execution = makeExecution({
					policy: 'none',
					mode: 'manual',
					nodes: [
						nodeWithCredential('cred-1', { id: 'node-1', name: 'DeletedNode' }),
						nodeWithCredential('cred-2', { id: 'node-2', name: 'InaccessibleNode' }),
					],
				});

				await service.processExecution(execution, { user: member });

				expect(
					credentialsPermissionChecker.findDeletedCredentialAccessForUser,
				).toHaveBeenCalledWith(member, ['cred-1'], {
					ignoreGlobalUseScope: true,
					excludeSeeOnlyRoles: false,
				});
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceCredentialUsabilityRedaction).toBe(true);
				expect(context.inaccessibleCredentialIds).toEqual(['cred-2']);
			});

			it('redacts it for a user who could not use the credential, who cannot reveal it', async () => {
				deleted('cred-1');
				recorded(false);

				await service.processExecution(executionUsing('cred-1'), { user: member });
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDeletedCredentialRedaction).toBe(true);
				expect(context.userCanReveal).toBe(false);

				await expect(
					service.processExecution(executionUsing('cred-1'), {
						user: member,
						redactExecutionData: false,
					}),
				).rejects.toThrow(ForbiddenError);
			});

			it('shows it to a user with the credential:share scope when no redaction policy applies', async () => {
				deleted('cred-1');
				recorded(false);

				await service.processExecution(executionUsing('cred-1'), { user: admin });

				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();
			});

			it('lets a user with the credential:share scope reveal it when a redaction policy applies', async () => {
				deleted('cred-1');
				recorded(false);
				workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(
					new Set(['workflow-123']),
				);

				await service.processExecution(
					makeExecution({ policy: 'all', mode: 'trigger', nodes: [nodeWithCredential('cred-1')] }),
					{ user: admin },
				);
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDeletedCredentialRedaction).toBe(true);
				expect(context.userCanReveal).toBe(true);
			});

			it('does not exempt the owner of the personal project', async () => {
				deleted('cred-1');
				recorded(false);
				ownershipService.getWorkflowProjectCached.mockResolvedValue(
					mock<Project>({ id: 'personal-project', type: 'personal' }),
				);
				ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(
					mock<User>({ id: member.id }),
				);

				await service.processExecution(executionUsing('cred-1'), { user: member });
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDeletedCredentialRedaction).toBe(true);
				expect(context.userCanReveal).toBe(false);
			});

			it('does not exempt the user an end-user credential execution ran as', async () => {
				deleted('cred-1');
				recorded(false);
				const execution = () =>
					makeExecution({
						policy: 'none',
						mode: 'manual',
						withDynamicCredentials: true,
						executedByUserId: member.id,
						nodes: [nodeWithCredential('cred-1')],
					});

				await service.processExecution(execution(), { user: member });
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDeletedCredentialRedaction).toBe(true);
				expect(context.userCanReveal).toBe(false);

				await expect(
					service.processExecution(execution(), { user: member, redactExecutionData: false }),
				).rejects.toThrow(ForbiddenError);
			});
		});

		describe('in an end-user credential execution', () => {
			const dynamicExecutionUsing = (credentialId: string, executedByUserId: string) =>
				makeExecution({
					policy: 'none',
					mode: 'manual',
					withDynamicCredentials: true,
					executedByUserId,
					nodes: [nodeWithCredential(credentialId)],
				});

			it('does not redact it for the user it ran as', async () => {
				deleted('cred-1');

				await service.processExecution(dynamicExecutionUsing('cred-1', member.id), {
					user: member,
				});
				expect(fullItemRedactionStrategy.apply).not.toHaveBeenCalled();

				await expect(
					service.processExecution(dynamicExecutionUsing('cred-1', member.id), {
						user: member,
						redactExecutionData: false,
					}),
				).resolves.toBeDefined();
			});

			it('does not let another user reveal it, even with the scope', async () => {
				deleted('cred-1');

				await service.processExecution(dynamicExecutionUsing('cred-1', 'another-user-id'), {
					user: admin,
				});
				const [, context] = fullItemRedactionStrategy.apply.mock.calls[0];
				expect(context.enforceDynCredRedaction).toBe(true);
				expect(context.userCanReveal).toBe(false);

				await expect(
					service.processExecution(dynamicExecutionUsing('cred-1', 'another-user-id'), {
						user: admin,
						redactExecutionData: false,
					}),
				).rejects.toThrow(ForbiddenError);
			});
		});
	});
});
