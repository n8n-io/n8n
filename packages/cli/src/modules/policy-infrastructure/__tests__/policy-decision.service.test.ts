import type { EventService } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import {
	type CredentialDecryptContext,
	type CredentialSaveContext,
	type CredentialTransferContext,
	type ExecutionAdmissionContext,
	type PolicyCheckClass,
	type PolicyCheckMetadata,
	type PolicyCheckResult,
	type RegisteredPolicyCheck,
	type WorkflowSaveContext,
	type WorkflowStartContext,
	type WorkflowTransferContext,
	workflowContentSubject,
} from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { classifyRestError, serializeInternalRestError } from '@n8n/backend-services';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';

import { PolicyCheckFailedError } from '@/policy/policy-check-failed.error';
import { PolicyDecisionService, withDeadline } from '../policy-decision.service';

const slackBlocked = {
	kind: 'node-type-unavailable',
	checkId: 'node-types',
	message: 'n8n-nodes-base.slack is not available',
	subject: 'n8n-nodes-base.slack',
	subjectType: 'nodeType',
	scope: 'instance',
	matchedRuleId: 'rule-7',
};

/** `slackBlocked` as the audit line records it — no `message`, and an admin policy by default. */
const slackAudited = {
	kind: 'node-type-unavailable',
	checkId: 'node-types',
	subject: 'n8n-nodes-base.slack',
	subjectType: 'nodeType',
	scope: 'instance',
	managedBy: 'admin',
	matchedRuleId: 'rule-7',
};

const codeBlocked = {
	kind: 'node-type-unavailable',
	checkId: 'other',
	message: 'n8n-nodes-base.code is not available',
	managedBy: 'n8n' as const,
};

const saveContext: WorkflowSaveContext = {
	workflow: { id: 'wf-1', name: 'My workflow', nodes: [] },
	storedWorkflow: null,
	projectId: 'proj-1',
};

const startContext: WorkflowStartContext = {
	workflow: { id: 'wf-1', name: 'My workflow', nodes: [] },
	projectId: 'proj-1',
};

const createContext: WorkflowSaveContext = {
	workflow: { id: null, name: 'Untitled workflow', nodes: [] },
	storedWorkflow: null,
	projectId: 'proj-1',
};

/** `saveContext` is a create — a save is an update only once it has a stored row. */
const updateContext: WorkflowSaveContext = {
	...saveContext,
	storedWorkflow: saveContext.workflow,
};

/** A create is a save with no stored row, whatever id the client put on the payload. */
const createWithClaimedIdContext: WorkflowSaveContext = {
	workflow: { id: 'wf-claimed', name: 'Untitled workflow', nodes: [] },
	storedWorkflow: null,
	projectId: 'proj-1',
};

const transferContext: WorkflowTransferContext = {
	workflow: { id: 'wf-1', name: 'My workflow', nodes: [] },
	targetProjectId: 'proj-2',
};

const credentialCreateContext: CredentialSaveContext = {
	credential: { id: null, type: 'slackApi' },
	storedCredential: null,
	projectId: 'proj-1',
};

/** Distinct ids, so the audit test proves the line records the stored row, not the payload. */
const credentialUpdateContext: CredentialSaveContext = {
	credential: { id: 'payload-cred', type: 'slackApi' },
	storedCredential: { id: 'cred-1', type: 'slackApi' },
	projectId: 'proj-1',
};

const credentialTransferContext: CredentialTransferContext = {
	credential: { id: 'cred-1', type: 'slackApi' },
	targetProjectId: 'proj-2',
};

const decryptContext: CredentialDecryptContext = {
	credentialType: 'slackApi',
	credentialId: 'cred-1',
	consumer: { nodeType: 'n8n-nodes-base.slack' },
	projectId: 'proj-1',
};

@Service()
class SilentCheck implements RegisteredPolicyCheck {
	readonly id = 'silent';

	async onWorkflowSave(): Promise<PolicyCheckResult> {
		return { violations: [] };
	}
}

@Service()
class SlackCheck implements RegisteredPolicyCheck {
	readonly id = 'node-types';

	async onWorkflowSave(): Promise<PolicyCheckResult> {
		return { violations: [slackBlocked], policyVersions: [{ scope: 'instance', version: 4 }] };
	}
}

@Service()
class CodeCheck implements RegisteredPolicyCheck {
	readonly id = 'other';

	async onWorkflowSave(): Promise<PolicyCheckResult> {
		return { violations: [codeBlocked], policyVersions: [{ scope: 'instance', version: 4 }] };
	}
}

@Service()
class BrokenCheck implements RegisteredPolicyCheck {
	readonly id = 'broken';

	async onWorkflowSave(): Promise<PolicyCheckResult> {
		throw new Error('the policy store connection dropped');
	}
}

@Service()
class HangingCheck implements RegisteredPolicyCheck {
	readonly id = 'hanging';

	async onWorkflowStart(): Promise<PolicyCheckResult> {
		return await new Promise(() => {});
	}
}

/** Honours the signal, the way a check talking to a store with an abortable client would. */
@Service()
class AbortAwareCheck implements RegisteredPolicyCheck {
	readonly id = 'abort-aware';

	aborted: unknown = null;

	async onWorkflowStart(
		_ctx: WorkflowStartContext,
		signal: AbortSignal,
	): Promise<PolicyCheckResult> {
		return await new Promise((_resolve, reject) => {
			signal.addEventListener('abort', () => {
				this.aborted = signal.reason;
				reject(new Error('aborted by signal'));
			});
		});
	}
}

/** Objects at the two points whose context is not a plain `{ workflow, projectId }`. */
@Service()
class OtherPointsCheck implements RegisteredPolicyCheck {
	readonly id = 'other-points';

	async onWorkflowTransfer(): Promise<PolicyCheckResult> {
		return { violations: [slackBlocked] };
	}

	async onCredentialDecrypt(): Promise<PolicyCheckResult> {
		return { violations: [slackBlocked] };
	}

	async onCredentialSave(): Promise<PolicyCheckResult> {
		return { violations: [slackBlocked] };
	}

	async onCredentialTransfer(): Promise<PolicyCheckResult> {
		return { violations: [slackBlocked] };
	}
}

/** Only implements `onWorkflowStart`, so it must not be called at other points. */
@Service()
class StartOnlyCheck implements RegisteredPolicyCheck {
	readonly id = 'start-only';

	onWorkflowStart = vi.fn(async (): Promise<PolicyCheckResult> => ({ violations: [] }));
}

const admissionContext: ExecutionAdmissionContext = {
	artifact: { kind: 'workflow', id: 'wf-1', name: 'Billing sync' },
	projectId: 'proj-1',
	projectType: 'team',
	mode: 'webhook',
	source: null,
	engine: 'v1',
};

const admissionViolations = [
	{
		kind: 'execution-limit',
		checkId: 'execution-limit',
		message: 'Project execution limit reached',
		scope: 'project',
		resetsAt: '2026-12-16T00:00:00.000Z',
	},
	{
		kind: 'execution-limit',
		checkId: 'execution-limit',
		message: 'Instance execution limit reached',
		scope: 'instance',
		resetsAt: '2027-01-01T00:00:00.000Z',
	},
];

@Service()
class AdmissionCheck implements RegisteredPolicyCheck {
	readonly id = 'admission';

	async onExecutionAdmission(): Promise<PolicyCheckResult> {
		return { violations: admissionViolations };
	}
}

@Service()
class BrokenAdmissionCheck implements RegisteredPolicyCheck {
	readonly id = 'broken-admission';

	async onExecutionAdmission(): Promise<PolicyCheckResult> {
		throw new Error('the policy snapshot is unreadable');
	}
}

@Service()
class HangingAdmissionCheck implements RegisteredPolicyCheck {
	readonly id = 'hanging-admission';

	async onExecutionAdmission(): Promise<PolicyCheckResult> {
		return await new Promise(() => {});
	}
}

const serviceWith = (...classes: PolicyCheckClass[]) => {
	const metadata = mock<PolicyCheckMetadata>({ getClasses: () => classes });

	return new PolicyDecisionService(mockLogger(), metadata, mock<EventService>());
};

/**
 * The service logs through the return value of `scoped()`, not the injected mock. `mockLogger`
 * hands back the same inner mock every call, so `audit` is the object the service writes to.
 */
const auditedServiceWith = (...classes: PolicyCheckClass[]) => {
	const logger = mockLogger();
	const metadata = mock<PolicyCheckMetadata>({ getClasses: () => classes });
	const eventService = mock<EventService>();

	return {
		service: new PolicyDecisionService(logger, metadata, eventService),
		audit: vi.mocked(logger.scoped('policy').warn),
		emit: eventService.emit,
	};
};

const alice = { id: 'user-1', email: 'alice@example.com', role: { slug: 'global:member' } };
const asAlice: PolicyActor = { kind: 'user', user: alice };
const unattended: PolicyActor = { kind: 'system', reason: 'execution' };

describe('PolicyDecisionService', () => {
	describe('enforce', () => {
		it('allows when no checks are registered', async () => {
			const decision = await serviceWith().enforce('workflowSave', saveContext, unattended);

			expect(decision).toEqual({ violations: [] });
		});

		it('allows when every registered check is silent', async () => {
			const decision = await serviceWith(SilentCheck).enforce(
				'workflowSave',
				saveContext,
				unattended,
			);

			expect(decision).toEqual({ violations: [] });
		});

		it('reports every violation, not just the first', async () => {
			const decision = await serviceWith(SlackCheck, CodeCheck).enforce(
				'workflowSave',
				saveContext,
				unattended,
			);

			expect(decision.violations).toEqual([slackBlocked, codeBlocked]);
		});

		it('merges the policy versions the checks read, without duplicates', async () => {
			const decision = await serviceWith(SlackCheck, CodeCheck).enforce(
				'workflowSave',
				saveContext,
				unattended,
			);

			expect(decision.policyVersions).toEqual([{ scope: 'instance', version: 4 }]);
		});

		it('blocks when a check throws, without leaking why', async () => {
			const error = await serviceWith(SilentCheck, BrokenCheck)
				.enforce('workflowSave', saveContext, unattended)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(PolicyCheckFailedError);
			const failure = error as PolicyCheckFailedError;
			expect(failure.message).not.toContain('policy store');
			expect(JSON.stringify(failure.meta)).not.toContain('policy store');
			expect(failure.meta.correlationIds).toHaveLength(1);
			expect(failure.httpStatusCode).toBe(503);
		});

		it('treats a check that overruns its deadline like one that threw', async () => {
			vi.useFakeTimers();

			try {
				const pending = serviceWith(HangingCheck)
					.enforce('workflowStart', startContext, unattended)
					.catch((e: unknown) => e);

				await vi.advanceTimersByTimeAsync(250);

				expect(await pending).toBeInstanceOf(PolicyCheckFailedError);
			} finally {
				vi.useRealTimers();
			}
		});

		it('signals a check that overruns, so it can stop its own work', async () => {
			vi.useFakeTimers();

			try {
				const pending = serviceWith(AbortAwareCheck)
					.enforce('workflowStart', startContext, unattended)
					.catch((e: unknown) => e);

				await vi.advanceTimersByTimeAsync(250);

				expect(await pending).toBeInstanceOf(PolicyCheckFailedError);
				expect(Container.get(AbortAwareCheck).aborted).toBeInstanceOf(OperationalError);
			} finally {
				vi.useRealTimers();
			}
		});

		it('only runs checks that implement the point', async () => {
			const service = serviceWith(StartOnlyCheck);

			await service.enforce('workflowSave', saveContext, unattended);

			expect(Container.get(StartOnlyCheck).onWorkflowStart).not.toHaveBeenCalled();
		});
	});

	describe('hasChecksFor', () => {
		it('is false when nothing is registered', () => {
			expect(serviceWith().hasChecksFor('workflowStart')).toBe(false);
		});

		it('is true for a point a registered check implements', () => {
			expect(serviceWith(StartOnlyCheck).hasChecksFor('workflowStart')).toBe(true);
		});

		it('is false for a point no registered check implements', () => {
			expect(serviceWith(SilentCheck).hasChecksFor('workflowStart')).toBe(false);
		});

		it('agrees with what enforce would run', async () => {
			const service = serviceWith(SilentCheck);

			expect(service.hasChecksFor('workflowSave')).toBe(true);
			expect((await service.enforce('workflowSave', saveContext, unattended)).violations).toEqual(
				[],
			);
			expect(service.hasChecksFor('workflowStart')).toBe(false);
		});
	});

	describe('evaluate', () => {
		it('returns an empty decision when no checks are registered', async () => {
			expect(await serviceWith().evaluate('workflowSave', saveContext)).toEqual({
				violations: [],
			});
		});

		it('returns violations rather than throwing', async () => {
			const decision = await serviceWith(SlackCheck).evaluate('workflowSave', saveContext);

			expect(decision.violations).toEqual([slackBlocked]);
			expect(decision.checkErrors).toBeUndefined();
		});

		it('keeps the surviving checks when one breaks', async () => {
			const decision = await serviceWith(SlackCheck, BrokenCheck).evaluate(
				'workflowSave',
				saveContext,
			);

			expect(decision.violations).toEqual([slackBlocked]);
			expect(decision.checkErrors).toHaveLength(1);
			expect(decision.checkErrors?.[0].checkId).toBe('broken');
			expect(decision.checkErrors?.[0].correlationId).toMatch(/^[0-9a-f-]{36}$/);
		});
	});

	describe('decision audit line', () => {
		it('writes one line naming the point, the objecting check and the violation', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', updateContext, unattended);

			expect(audit).toHaveBeenCalledTimes(1);
			expect(audit).toHaveBeenCalledWith(
				'Policy blocked workflowSave (workflowId=wf-1, projectId=proj-1, violations=node-type-unavailable[scope=instance])',
				{
					point: 'workflowSave',
					outcome: 'violation',
					durationMs: expect.any(Number),
					checkIds: ['node-types'],
					violations: [slackAudited],
					policyVersions: [{ scope: 'instance', version: 4 }],
					workflowId: 'wf-1',
					workflowName: 'My workflow',
					projectId: 'proj-1',
				},
			);
		});

		it('keeps the violation message out of the line', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', saveContext, unattended);

			expect(JSON.stringify(audit.mock.calls[0][1])).not.toContain('is not available');
		});

		it('writes one line for the decision, not one per objecting check, with who manages each policy', async () => {
			const { service, audit } = auditedServiceWith(SilentCheck, SlackCheck, CodeCheck);

			await service.enforce('workflowSave', saveContext, unattended);

			expect(audit).toHaveBeenCalledTimes(1);
			expect(audit.mock.calls[0][0]).toBe(
				'Policy blocked workflowSave (projectId=proj-1, violations=node-type-unavailable[scope=instance]+node-type-unavailable)',
			);
			expect(audit.mock.calls[0][1]).toMatchObject({
				checkIds: ['silent', 'node-types', 'other'],
				violations: [slackAudited, { checkId: 'other', managedBy: 'n8n' }],
			});
		});

		it('names the workflow when a create has no id to name', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', createContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				workflowId: null,
				workflowName: 'Untitled workflow',
			});
		});

		it('does not record a create id the client supplied, which the seal discards too', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', createWithClaimedIdContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				workflowId: null,
				workflowName: 'Untitled workflow',
			});
			expect(JSON.stringify(audit.mock.calls[0][1])).not.toContain('wf-claimed');
		});

		it('names an agent as an agent, not as a workflow', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);
			const agent = {
				id: 'agent-1',
				name: 'Support agent',
				nodes: [],
				artifactKind: 'agent' as const,
			};

			await service.enforce(
				'workflowSave',
				{ workflow: agent, storedWorkflow: agent, projectId: 'proj-1' },
				asAlice,
			);

			expect(audit.mock.calls[0][1]).toMatchObject({
				agentId: 'agent-1',
				agentName: 'Support agent',
				projectId: 'proj-1',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('workflowId');
		});

		it('records the project a transfer moves into', async () => {
			const { service, audit } = auditedServiceWith(OtherPointsCheck);

			await service.enforce('workflowTransfer', transferContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({ projectId: 'proj-2' });
		});

		it('records a credential create by type, with no id', async () => {
			const { service, audit } = auditedServiceWith(OtherPointsCheck);

			await service.enforce('credentialSave', credentialCreateContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				credentialId: null,
				credentialType: 'slackApi',
				projectId: 'proj-1',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('workflowId');
		});

		it('records a credential update by its stored id', async () => {
			const { service, audit } = auditedServiceWith(OtherPointsCheck);

			await service.enforce('credentialSave', credentialUpdateContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				credentialId: 'cred-1',
				credentialType: 'slackApi',
			});
			expect(JSON.stringify(audit.mock.calls[0][1])).not.toContain('payload-cred');
		});

		it('records the project a credential transfer moves into', async () => {
			const { service, audit } = auditedServiceWith(OtherPointsCheck);

			await service.enforce('credentialTransfer', credentialTransferContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				credentialId: 'cred-1',
				credentialType: 'slackApi',
				projectId: 'proj-2',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('workflowId');
		});

		it('records the credential and the node asking for it', async () => {
			const { service, audit } = auditedServiceWith(OtherPointsCheck);

			await service.enforce('credentialDecrypt', decryptContext, unattended);

			expect(audit.mock.calls[0][1]).toMatchObject({
				credentialId: 'cred-1',
				credentialType: 'slackApi',
				consumerNodeType: 'n8n-nodes-base.slack',
				projectId: 'proj-1',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('workflowId');
		});

		it('writes a line when a check failure blocks, tied to the check error logs', async () => {
			const { service, audit } = auditedServiceWith(SilentCheck, BrokenCheck);

			const error = (await service
				.enforce('workflowSave', saveContext, unattended)
				.catch((e: unknown) => e)) as PolicyCheckFailedError;

			expect(audit).toHaveBeenCalledTimes(1);
			expect(audit).toHaveBeenCalledWith(
				'Policy could not be verified for workflowSave, so it was blocked',
				expect.objectContaining({
					outcome: 'checkFailure',
					checkIds: ['silent', 'broken'],
					violations: [],
					correlationIds: error.meta.correlationIds,
				}),
			);
		});

		it('keeps what the answered checks said on a check failure line', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck, BrokenCheck);

			await service.enforce('workflowSave', saveContext, unattended).catch(() => {});

			expect(audit.mock.calls[0][1]).toMatchObject({
				outcome: 'checkFailure',
				violations: [slackAudited],
				policyVersions: [{ scope: 'instance', version: 4 }],
			});
		});

		it('stays silent when every check is silent', async () => {
			const { service, audit } = auditedServiceWith(SilentCheck);

			await service.enforce('workflowSave', saveContext, unattended);

			expect(audit).not.toHaveBeenCalled();
		});

		it('stays silent when no check is registered', async () => {
			const { service, audit } = auditedServiceWith();

			await service.enforce('workflowSave', saveContext, unattended);

			expect(audit).not.toHaveBeenCalled();
		});

		it('stays silent for an evaluate that finds violations', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);

			const decision = await service.evaluate('workflowSave', saveContext);

			expect(decision.violations).toEqual([slackBlocked]);
			expect(audit).not.toHaveBeenCalled();
		});

		it('stays silent for an evaluate that hits a broken check', async () => {
			const { service, audit } = auditedServiceWith(BrokenCheck);

			await service.evaluate('workflowSave', saveContext);

			expect(audit).not.toHaveBeenCalled();
		});

		it('writes the line when the proxy vetoes a save', async () => {
			const { service, audit } = auditedServiceWith(SlackCheck);
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(service);

			await expect(proxy.enforceWorkflowSave(saveContext, unattended)).rejects.toBeInstanceOf(
				PolicyViolationError,
			);
			expect(audit).toHaveBeenCalledTimes(1);
			expect(audit).toHaveBeenCalledWith(
				'Policy blocked workflowSave (projectId=proj-1, violations=node-type-unavailable[scope=instance])',
				expect.objectContaining({ violations: [slackAudited] }),
			);
		});
	});

	describe('log streaming event', () => {
		it('emits one event with the point, checks, violations, versions and user', async () => {
			const { service, emit } = auditedServiceWith(SlackCheck);
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(service);

			await expect(proxy.enforceWorkflowSave(updateContext, asAlice)).rejects.toBeInstanceOf(
				PolicyViolationError,
			);

			expect(emit).toHaveBeenCalledTimes(1);
			expect(emit).toHaveBeenCalledWith('policy-decision-blocked', {
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: expect.any(Number),
				checkIds: ['node-types'],
				violations: [slackAudited],
				policyVersions: [{ scope: 'instance', version: 4 }],
				workflowId: 'wf-1',
				workflowName: 'My workflow',
				projectId: 'proj-1',
				actorType: 'user',
				user: alice,
			});
		});

		it('emits a check failure with its correlation ids and no check internals', async () => {
			const { service, emit } = auditedServiceWith(BrokenCheck);

			const error = (await service
				.enforce('workflowSave', saveContext, asAlice)
				.catch((e: unknown) => e)) as PolicyCheckFailedError;

			expect(emit).toHaveBeenCalledTimes(1);
			const [, payload] = emit.mock.calls[0];
			expect(payload).toMatchObject({
				outcome: 'checkFailure',
				correlationIds: error.meta.correlationIds,
			});
			expect(JSON.stringify(payload)).not.toContain('policy store');
		});

		it('sends a null user and the reason for a system actor', async () => {
			const { service, emit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', saveContext, unattended);

			expect(emit).toHaveBeenCalledWith(
				'policy-decision-blocked',
				expect.objectContaining({ actorType: 'system', user: null, systemReason: 'execution' }),
			);
		});

		it('still writes the decision line alongside the event', async () => {
			const { service, audit, emit } = auditedServiceWith(SlackCheck);

			await service.enforce('workflowSave', saveContext, asAlice);

			expect(audit).toHaveBeenCalledTimes(1);
			expect(emit).toHaveBeenCalledTimes(1);
		});

		it('emits nothing for an allowed action', async () => {
			const { service, emit } = auditedServiceWith(SilentCheck);

			await service.enforce('workflowSave', saveContext, asAlice);

			expect(emit).not.toHaveBeenCalled();
		});

		it('emits nothing for an evaluate, even one that finds violations or breaks', async () => {
			const { service, emit } = auditedServiceWith(SlackCheck, BrokenCheck);

			const decision = await service.evaluate('workflowSave', saveContext);

			expect(decision.violations).toEqual([slackBlocked]);
			expect(emit).not.toHaveBeenCalled();
		});
	});

	describe('check resolution', () => {
		it('reads the registry per decision, so a check registered later still runs', async () => {
			const classes: PolicyCheckClass[] = [];
			const metadata = mock<PolicyCheckMetadata>({ getClasses: () => classes });
			const service = new PolicyDecisionService(mockLogger(), metadata, mock<EventService>());

			expect(await service.enforce('workflowSave', saveContext, unattended)).toEqual({
				violations: [],
			});

			classes.push(SlackCheck);

			const decision = await service.enforce('workflowSave', saveContext, unattended);
			expect(decision.violations).toEqual([slackBlocked]);
		});
	});

	describe('executionAdmission', () => {
		it('returns the violation a check raises', async () => {
			const decision = await serviceWith(AdmissionCheck).enforce(
				'executionAdmission',
				admissionContext,
				unattended,
			);

			expect(decision.violations).toEqual(admissionViolations);
		});

		it('allows when no checks are registered', async () => {
			const service = serviceWith();

			expect(await service.enforce('executionAdmission', admissionContext, unattended)).toEqual({
				violations: [],
			});
			expect(service.hasChecksFor('executionAdmission')).toBe(false);
		});

		it('blocks with a 503 when a check throws, without its message', async () => {
			const error = await serviceWith(BrokenAdmissionCheck)
				.enforce('executionAdmission', admissionContext, unattended)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(PolicyCheckFailedError);
			expect((error as PolicyCheckFailedError).httpStatusCode).toBe(503);
			expect((error as PolicyCheckFailedError).message).not.toContain('snapshot');
		});

		it('treats a check that overruns the 250 ms deadline as a failure', async () => {
			vi.useFakeTimers();

			try {
				let settled = false;
				const pending = serviceWith(HangingAdmissionCheck)
					.enforce('executionAdmission', admissionContext, unattended)
					.catch((e: unknown) => e)
					.finally(() => {
						settled = true;
					});

				await vi.advanceTimersByTimeAsync(249);
				expect(settled).toBe(false);

				await vi.advanceTimersByTimeAsync(1);
				expect(await pending).toBeInstanceOf(PolicyCheckFailedError);
			} finally {
				vi.useRealTimers();
			}
		});

		it('keeps the check error and writes no audit line or event on evaluate', async () => {
			const { service, audit, emit } = auditedServiceWith(BrokenAdmissionCheck);

			const decision = await service.evaluate('executionAdmission', admissionContext);

			expect(decision.checkErrors?.[0].checkId).toBe('broken-admission');
			expect(audit).not.toHaveBeenCalled();
			expect(emit).not.toHaveBeenCalled();
		});

		it('writes no audit line or event when no check is registered', async () => {
			const { service, audit, emit } = auditedServiceWith();

			await service.enforce('executionAdmission', admissionContext, unattended);

			expect(audit).not.toHaveBeenCalled();
			expect(emit).not.toHaveBeenCalled();
		});

		it('names a workflow admission by id and name, with no agent fields', async () => {
			const { service, audit, emit } = auditedServiceWith(AdmissionCheck);

			await service.enforce('executionAdmission', admissionContext, unattended);

			expect(audit).toHaveBeenCalledTimes(1);
			expect(audit.mock.calls[0][0]).toBe(
				'Policy blocked executionAdmission (workflowId=wf-1, projectId=proj-1, violations=execution-limit[scope=project resetsAt=2026-12-16T00:00:00.000Z]+execution-limit[scope=instance resetsAt=2027-01-01T00:00:00.000Z])',
			);
			expect(audit.mock.calls[0][1]).toMatchObject({
				workflowId: 'wf-1',
				workflowName: 'Billing sync',
				projectId: 'proj-1',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('agentId');
			expect(emit.mock.calls[0][1]).not.toHaveProperty('violations.0.resetsAt');
			expect(emit.mock.calls[0][1]).not.toHaveProperty('violations.1.resetsAt');
		});

		it('names an agent admission as an agent, with no workflow fields', async () => {
			const { service, audit } = auditedServiceWith(AdmissionCheck);
			const agentContext: ExecutionAdmissionContext = {
				...admissionContext,
				artifact: { kind: 'agent', id: 'agent-1', name: 'Support agent' },
				mode: 'agent',
			};

			await service.enforce('executionAdmission', agentContext, unattended);

			expect(audit.mock.calls[0][0]).toBe(
				'Policy blocked executionAdmission (agentId=agent-1, projectId=proj-1, violations=execution-limit[scope=project resetsAt=2026-12-16T00:00:00.000Z]+execution-limit[scope=instance resetsAt=2027-01-01T00:00:00.000Z])',
			);
			expect(audit.mock.calls[0][1]).toMatchObject({
				agentId: 'agent-1',
				agentName: 'Support agent',
				projectId: 'proj-1',
			});
			expect(audit.mock.calls[0][1]).not.toHaveProperty('workflowId');
		});

		it('records a system actor by reason, with no execution id when none is given', async () => {
			const { service, emit } = auditedServiceWith(AdmissionCheck);

			await service.enforce('executionAdmission', admissionContext, unattended);

			expect(emit).toHaveBeenCalledWith(
				'policy-decision-blocked',
				expect.objectContaining({ actorType: 'system', systemReason: 'execution' }),
			);
			expect(emit.mock.calls[0][1]).not.toHaveProperty('executionId');
		});

		it('records the execution id of a system actor when one is given', async () => {
			const { service, emit } = auditedServiceWith(AdmissionCheck);
			const actor: PolicyActor = { kind: 'system', reason: 'execution', executionId: 'exec-1' };

			await service.enforce('executionAdmission', admissionContext, actor);

			expect(emit.mock.calls[0][1]).toHaveProperty('executionId', 'exec-1');
		});
	});

	describe('through the enforcement proxy', () => {
		it('turns violations into a PolicyViolationError', async () => {
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(serviceWith(SlackCheck));

			const error = await proxy
				.enforceWorkflowSave(saveContext, unattended)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(PolicyViolationError);
			expect((error as PolicyViolationError).violations).toEqual([slackBlocked]);
		});

		it('clears a create against its content, not the client id', async () => {
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(serviceWith(SilentCheck));

			const token = await proxy.enforceWorkflowSave(saveContext, unattended);

			expect(token.subject).toEqual(workflowContentSubject(saveContext.workflow));
			expect(token.subject.id).not.toBe('wf-1');
		});

		it('clears an update against the stored row id', async () => {
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(serviceWith(SilentCheck));

			const token = await proxy.enforceWorkflowSave(
				{ ...saveContext, storedWorkflow: saveContext.workflow },
				unattended,
			);

			expect(token.subject).toEqual({ type: 'workflow', id: 'wf-1' });
		});

		it('lets a check failure through as-is, so the action is blocked', async () => {
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(serviceWith(BrokenCheck));

			await expect(proxy.enforceWorkflowSave(saveContext, unattended)).rejects.toBeInstanceOf(
				PolicyCheckFailedError,
			);
		});

		it('keeps the check failure out of the REST response body', async () => {
			const proxy = new PolicyEnforcementService();
			proxy.setImplementation(serviceWith(BrokenCheck));

			const error = await proxy
				.enforceWorkflowSave(saveContext, unattended)
				.catch((e: unknown) => e);
			const { status, body } = serializeInternalRestError(classifyRestError(error as Error));

			expect(status).toBe(503);
			expect(JSON.stringify(body)).not.toContain('policy store');
			expect(body.meta).toEqual({ correlationIds: [expect.any(String)] });
		});
	});
});

describe('withDeadline', () => {
	const afterDeadline = async (work: (signal: AbortSignal) => Promise<unknown>) => {
		vi.useFakeTimers();

		try {
			const pending = withDeadline(work, 250).catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(250);

			return await pending;
		} finally {
			vi.useRealTimers();
		}
	};

	it('rejects when a check resolves from its abort handler', async () => {
		const resolvesOnAbort = async (signal: AbortSignal) =>
			await new Promise((resolve) => signal.addEventListener('abort', () => resolve('too late')));

		expect(await afterDeadline(resolvesOnAbort)).toBeInstanceOf(OperationalError);
	});

	it('rejects when a check ignores the signal entirely', async () => {
		const ignoresSignal = async () => await new Promise(() => {});

		expect(await afterDeadline(ignoresSignal)).toBeInstanceOf(OperationalError);
	});

	it('returns the answer when the check beats the deadline', async () => {
		expect(await withDeadline(async () => 'in time', 250)).toBe('in time');
	});
});
