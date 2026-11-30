import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';
import type {
	CredentialResolutionRequest,
	ExecutionSecurityContext,
	ICredentialDataDecryptedObject,
	IExecuteData,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';

import { CredentialsHelper } from '@/credentials-helper';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { UnifiedCredentialResolverService } from '@/modules/security-context/unified-credential-resolver.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';

import type { ResolveCredentialRequest } from './engine-credentials.contract';

interface PendingCredentialResolution {
	readonly request: ResolveCredentialRequest;
	readonly additionalData: IWorkflowExecuteAdditionalData;
}

/**
 * `getDecrypted` reads the consumer node type for the policy check from
 * `executeData.node.type`. The data plane sends the type only, so the rest of
 * the node is a placeholder. Nothing else in `getDecrypted` reads it: the node
 * has no parameters, so credential expressions resolve as they do with no
 * `executeData` at all.
 */
function toExecuteData(nodeType: string): IExecuteData {
	return {
		node: { id: '', name: '', type: nodeType, typeVersion: 0, position: [0, 0], parameters: {} },
		data: {},
		source: null,
	};
}

/**
 * Resolves a credential for the engine v2 data plane. The data plane has no
 * credential store and no encryption key, so this is the only place where a
 * step's credential is decrypted.
 */
@Service()
export class EngineCredentialsService {
	private readonly pendingResolutions = new WeakMap<
		CredentialResolutionRequest,
		PendingCredentialResolution
	>();

	constructor(
		private readonly permissionChecker: CredentialsPermissionChecker,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly unifiedCredentialResolver: UnifiedCredentialResolverService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
		this.unifiedCredentialResolver.registerProvider({
			sourceKind: 'workflow-store',
			supports: (req) => req.sourceKind === 'workflow-store' && this.pendingResolutions.has(req),
			resolve: async (_securityCtx, req) => {
				const pending = this.pendingResolutions.get(req);
				if (!pending) {
					throw new CredentialNotFoundError(req.credentialId ?? 'unknown');
				}
				const { credential, execution, consumer } = pending.request;
				const decrypted = await this.credentialsHelper.getDecrypted(
					pending.additionalData,
					{ id: credential.id, name: credential.name },
					credential.type,
					execution.mode,
					toExecuteData(consumer.nodeType),
				);
				return {
					data: decrypted,
					sourceKind: 'workflow-store',
					credentialId: credential.id,
					release() {
						// Decrypted object is handed directly to the control-plane response serializer.
					},
				};
			},
		});
	}

	/**
	 * Throws `ForbiddenError` when the credential is not shared with one of the
	 * workflow's projects, and `NotFoundError` when no credential has that id
	 * and type. The access check runs before the row is loaded, so an unknown
	 * id is usually refused as forbidden. The one exception is a workflow in the
	 * personal project of a user with global credential access: the check
	 * grants every id, so an unknown id is reported as not found.
	 */
	async resolve(request: ResolveCredentialRequest): Promise<ICredentialDataDecryptedObject> {
		const { credential, execution, context, consumer } = request;
		// Checked on every request. The token proves the caller is the engine,
		// not that this workflow may use this credential. The dispatcher ran the
		// same check when the execution started, but a credential can be unshared
		// from the workflow's project while the execution is still running.
		const { inaccessibleIds } = await this.permissionChecker.findInaccessible(
			execution.workflowId,
			[credential.id],
			context.userId,
		);
		if (inaccessibleIds.length > 0) {
			this.logger.warn(
				`Refused credential "${credential.id}" to workflow "${execution.workflowId}" - not shared with its projects`,
			);
			throw new ForbiddenError('Credential is not shared with the workflow');
		}

		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			userId: context.userId,
			workflowId: execution.workflowId,
			projectId: context.projectId,
		});
		additionalData.executionId = execution.executionId;

		const securityCtx: ExecutionSecurityContext = Object.freeze({
			actor: Object.freeze(
				typeof context.userId === 'string' && context.userId.trim().length > 0
					? { kind: 'user' as const, id: context.userId.trim() }
					: { kind: 'service' as const, id: `engine-v2:${execution.mode}` },
			),
			authMethod: execution.mode === 'manual' ? 'session' : 'system',
			projectId:
				typeof context.projectId === 'string' && context.projectId.trim().length > 0
					? context.projectId.trim()
					: execution.workflowId,
			redactionFloor: Object.freeze({
				version: 2 as const,
				production: true,
				manual: false,
				source: 'instance' as const,
			}),
			trustSource: 'cp-sts',
		});

		const resolutionRequest: CredentialResolutionRequest = {
			sourceKind: 'workflow-store',
			credentialId: credential.id,
			credentialType: credential.type,
			nodeType: consumer.nodeType,
		};
		this.pendingResolutions.set(resolutionRequest, { request, additionalData });

		try {
			return await this.unifiedCredentialResolver.withCredentialLease(
				securityCtx,
				resolutionRequest,
				async (lease) => lease.data as ICredentialDataDecryptedObject,
			);
		} catch (error) {
			if (error instanceof CredentialNotFoundError) throw new NotFoundError(error.message);
			throw error;
		} finally {
			this.pendingResolutions.delete(resolutionRequest);
		}
	}
}
