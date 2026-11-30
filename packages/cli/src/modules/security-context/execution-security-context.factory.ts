import { Service } from '@n8n/di';
import type { CallerContext } from '@n8n/engine';
import type {
	AuthMethod,
	ExecutionSecurityContext,
	IWorkflowBase,
	PrincipalRef,
	RedactionPolicyRef,
	TrustSource,
} from 'n8n-workflow';
import { deriveChildSecurityContext, policyToChannels } from 'n8n-workflow';

import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { OwnershipService } from '@/services/ownership.service';

export interface AdmissionSecurityInput {
	readonly workflow: Pick<IWorkflowBase, 'id' | 'settings'>;
	readonly actor: PrincipalRef;
	readonly onBehalfOf?: PrincipalRef;
	readonly authMethod: AuthMethod;
	readonly projectId?: string;
	readonly trustSource?: TrustSource;
	readonly parentContext?: ExecutionSecurityContext;
}

export class SecurityContextAdmissionError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'SecurityContextAdmissionError';
	}
}

/**
 * Step 1 of the locked Execution Admission Pipeline: constructs and seals the
 * immutable {@link ExecutionSecurityContext} before backpressure, quota, or
 * `HooksApi.v2` pre-execute checks run.
 *
 * Fails closed when redaction floor or project ownership cannot be resolved.
 */
@Service()
export class ExecutionSecurityContextFactory {
	constructor(
		private readonly instanceRedactionEnforcement: InstanceRedactionEnforcementService,
		private readonly ownershipService: OwnershipService,
	) {}

	async createForAdmission(input: AdmissionSecurityInput): Promise<ExecutionSecurityContext> {
		if (!input.actor || typeof input.actor.id !== 'string' || input.actor.id.trim().length === 0) {
			throw new SecurityContextAdmissionError('Actor id must be a non-empty string');
		}
		if (
			input.onBehalfOf !== undefined &&
			(typeof input.onBehalfOf.id !== 'string' || input.onBehalfOf.id.trim().length === 0)
		) {
			throw new SecurityContextAdmissionError('onBehalfOf id must be a non-empty string');
		}

		const projectId = await this.resolveProjectId(input);
		const redactionFloor = await this.resolveRedactionFloor(input.workflow);

		if (input.parentContext) {
			return deriveChildSecurityContext(input.parentContext, {
				projectId,
				actor: input.actor,
				redactionFloor,
			});
		}

		return Object.freeze({
			actor: Object.freeze({ ...input.actor }),
			...(input.onBehalfOf ? { onBehalfOf: Object.freeze({ ...input.onBehalfOf }) } : {}),
			authMethod: input.authMethod,
			projectId,
			redactionFloor,
			trustSource: input.trustSource ?? 'local',
		});
	}

	/**
	 * Projects a sealed {@link ExecutionSecurityContext} onto Engine v2's
	 * {@link CallerContext} so Engine v2 steps and caller-identity triggers
	 * receive verified actor, OBO, projectId, and redactionFloor invariants.
	 */
	toCallerContext(securityContext: ExecutionSecurityContext, hostMode: string): CallerContext {
		const userId = securityContext.onBehalfOf
			? securityContext.onBehalfOf.kind === 'user'
				? securityContext.onBehalfOf.id
				: undefined
			: securityContext.actor.kind === 'user'
				? securityContext.actor.id
				: undefined;

		return Object.freeze({
			...(userId ? { userId } : {}),
			projectId: securityContext.projectId,
			hostMode,
			securityContext,
		});
	}

	private async resolveProjectId(input: AdmissionSecurityInput): Promise<string> {
		// Always derive project ownership from authoritative server state; never trust
		// caller-supplied projectId values.
		try {
			const project = await this.ownershipService.getWorkflowProjectCached(input.workflow.id);
			const projectId = typeof project?.id === 'string' ? project.id.trim() : '';
			if (projectId.length === 0) {
				throw new SecurityContextAdmissionError(
					`Cannot resolve owning project for workflow ${input.workflow.id}`,
				);
			}
			return projectId;
		} catch (error) {
			if (error instanceof SecurityContextAdmissionError) throw error;
			throw new SecurityContextAdmissionError(
				`Failed to resolve owning project for workflow ${input.workflow.id}`,
				{ cause: error },
			);
		}
	}

	private async resolveRedactionFloor(
		workflow: Pick<IWorkflowBase, 'id' | 'settings'>,
	): Promise<RedactionPolicyRef> {
		let floor: 'off' | 'production' | 'all';
		try {
			floor = await this.instanceRedactionEnforcement.get();
		} catch (error) {
			throw new SecurityContextAdmissionError(
				`Failed to resolve instance redaction floor for workflow ${workflow.id}`,
				{ cause: error },
			);
		}

		const floorProduction = floor === 'production' || floor === 'all';
		const floorManual = floor === 'all';

		const workflowChannels = policyToChannels(workflow.settings?.redactionPolicy ?? 'none');
		const manual = floorManual || workflowChannels.manual;
		const production = floorProduction || workflowChannels.production || manual;

		const floorRaised =
			(floorManual && !workflowChannels.manual) ||
			(floorProduction && !workflowChannels.production);

		return Object.freeze({
			version: 2,
			production,
			manual,
			source: floorRaised ? 'instance' : 'workflow',
		});
	}
}
