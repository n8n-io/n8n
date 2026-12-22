import type {
	InstanceAiEvalMockedCredential,
	InstanceAiEvalRewrittenCredential,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import { buildEvalMockCredentials } from 'n8n-core';
import type {
	ICredentialDataDecryptedObject,
	ICredentials,
	ICredentialsExpressionResolveValues,
	IExecuteData,
	IGetDecryptedCredentialsOptions,
	IHttpRequestHelper,
	IHttpRequestOptions,
	INode,
	INodeCredentialsDetails,
	INodeProperties,
	IRequestOptionsSimplified,
	IWorkflowExecuteAdditionalData,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { ICredentialsHelper } from 'n8n-workflow';

import { CredentialNotFoundError } from '@/errors/credential-not-found.error';

import { isVendorSdkSubNode } from './workflow-analysis';

const MOCK_MARKER = '__evalMockedCredential' as const;

// `pathPrefix` must match what the vendor SDK appends to `baseURL`. OpenAI SDK appends
// `/chat/completions`, so credentials.url must include `/v1` for the wire server route to match.
export const EVAL_PROVIDER_URL_FIELD: Record<string, { field: string; pathPrefix: string }> = {
	openAiApi: { field: 'url', pathPrefix: '/v1' },
};

function getCredentialId(nodeCredentials: INodeCredentialsDetails): string | undefined {
	return nodeCredentials.id ? nodeCredentials.id : undefined;
}

/** CredentialsHelper proxy for eval: tolerates missing credentials and (optionally) rewrites vendor URLs to the wire server. */
export class EvalMockedCredentialsHelper extends ICredentialsHelper {
	readonly mockedCredentials: InstanceAiEvalMockedCredential[] = [];
	readonly rewrittenCredentials: InstanceAiEvalRewrittenCredential[] = [];
	/** Vendor sub-node calls this run could not point at the wire server, one per (node, reason). */
	readonly interceptionGaps: string[] = [];

	constructor(
		private readonly inner: ICredentialsHelper,
		private readonly serverUrl: string | undefined,
		private readonly logger: Logger,
		private readonly subNodeToRoot?: ReadonlyMap<string, string>,
		/** Credentials a simulated-services tenant issued, by type: they replace the stored one. */
		private readonly issued?: ReadonlyMap<string, Record<string, unknown>>,
	) {
		super();
	}

	getParentTypes(name: string): string[] {
		return this.inner.getParentTypes(name);
	}

	async authenticate(
		credentials: ICredentialDataDecryptedObject,
		typeName: string,
		requestOptions: IHttpRequestOptions | IRequestOptionsSimplified,
		workflow: Workflow,
		node: INode,
	): Promise<IHttpRequestOptions> {
		if (credentials[MOCK_MARKER] === true) {
			return requestOptions as IHttpRequestOptions;
		}
		return await this.inner.authenticate(credentials, typeName, requestOptions, workflow, node);
	}

	async preAuthentication(
		helpers: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
		typeName: string,
		node: INode,
		credentialsExpired: boolean,
	): Promise<ICredentialDataDecryptedObject | undefined> {
		if (credentials[MOCK_MARKER] === true) return credentials;
		return await this.inner.preAuthentication(
			helpers,
			credentials,
			typeName,
			node,
			credentialsExpired,
		);
	}

	async runPreAuthentication(
		helpers: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
		typeName: string,
	): Promise<ICredentialDataDecryptedObject | undefined> {
		if (credentials[MOCK_MARKER] === true) return credentials;
		return await this.inner.runPreAuthentication(helpers, credentials, typeName);
	}

	async getCredentials(
		nodeCredentials: INodeCredentialsDetails,
		type: string,
	): Promise<ICredentials> {
		return await this.inner.getCredentials(nodeCredentials, type);
	}

	async getDecrypted(
		additionalData: IWorkflowExecuteAdditionalData,
		nodeCredentials: INodeCredentialsDetails,
		type: string,
		mode: WorkflowExecuteMode,
		executeData?: IExecuteData,
		raw?: boolean,
		expressionResolveValues?: ICredentialsExpressionResolveValues,
		options?: IGetDecryptedCredentialsOptions,
	): Promise<ICredentialDataDecryptedObject> {
		const issued = this.issued?.get(type);
		if (issued) return { ...issued } as ICredentialDataDecryptedObject;

		// Id-less refs make the inner helper throw UnexpectedError (not CredentialNotFoundError),
		// which the catch below won't handle — synthesize a mock here instead of delegating.
		if (!nodeCredentials.id) {
			this.mockedCredentials.push({
				nodeName: executeData?.node?.name ?? 'unknown',
				credentialType: type,
				credentialId: undefined,
			});
			const synthesized = {
				...buildEvalMockCredentials(this.inner.getCredentialsProperties(type)),
				[MOCK_MARKER]: true,
			} as ICredentialDataDecryptedObject;
			return this.applyServerUrlRewrite(synthesized, type, nodeCredentials, executeData);
		}

		let credentials: ICredentialDataDecryptedObject;
		try {
			credentials = await this.inner.getDecrypted(
				additionalData,
				nodeCredentials,
				type,
				mode,
				executeData,
				raw,
				expressionResolveValues,
				options,
			);
		} catch (error) {
			if (!(error instanceof CredentialNotFoundError)) throw error;

			// id present but absent from the DB — a bare marker stub is enough; URL rewrite still runs below.
			this.mockedCredentials.push({
				nodeName: executeData?.node?.name ?? 'unknown',
				credentialType: type,
				credentialId: getCredentialId(nodeCredentials),
			});
			credentials = { [MOCK_MARKER]: true };
		}

		return this.applyServerUrlRewrite(credentials, type, nodeCredentials, executeData);
	}

	// Only vendor sub-nodes: every other node's traffic reaches the HTTP mock whatever its credential URL.
	private recordInterceptionGap(node: INode | undefined, reason: string): void {
		if (!node || !isVendorSdkSubNode(node.type)) return;
		const message =
			`Vendor sub-node "${node.name}" (${node.type}) executed without interception — ${reason}. ` +
			'Its model/embedding call did not reach the mock layer, so this scenario did not exercise the built workflow.';
		if (!this.interceptionGaps.includes(message)) this.interceptionGaps.push(message);
	}

	private applyServerUrlRewrite(
		credentials: ICredentialDataDecryptedObject,
		type: string,
		nodeCredentials: INodeCredentialsDetails,
		executeData: IExecuteData | undefined,
	): ICredentialDataDecryptedObject {
		if (!this.serverUrl) {
			this.recordInterceptionGap(
				executeData?.node,
				'vendor SDK interception is not active for this run',
			);
			return credentials;
		}
		const mapping = EVAL_PROVIDER_URL_FIELD[type];
		if (!mapping) {
			// No rewrite mapping — vendor SDK will hit its default URL. Refused upfront
			// by assertUnpinCompatibility for LLM sub-nodes; this branch is for non-LLM HTTP creds.
			this.recordInterceptionGap(
				executeData?.node,
				`credential type "${type}" has no wire-server URL rewrite mapping`,
			);
			this.logger.warn(
				`[EvalMock] No URL rewrite mapping for credential type "${type}" — ` +
					`vendor traffic from "${executeData?.node?.name ?? 'unknown'}" will hit the real provider.`,
			);
			return credentials;
		}

		const { field, pathPrefix } = mapping;
		const subNodeName = executeData?.node?.name;
		const rootName = subNodeName ? this.subNodeToRoot?.get(subNodeName) : undefined;

		if (subNodeName && !rootName && this.subNodeToRoot) {
			// Sub-node not in routing map — unexpected topology; wire server's
			// unrouted-/v1 handler will surface this loudly too.
			this.recordInterceptionGap(
				executeData?.node,
				'it has no vendor LLM routing entry, so its traffic reaches the wire server unrouted',
			);
			this.logger.warn(
				`[EvalMock] No vendor LLM routing entry for sub-node "${subNodeName}" — ` +
					'wire-server attribution will be unrouted. Check buildVendorLlmRouting coverage.',
			);
		}

		this.rewrittenCredentials.push({
			nodeName: subNodeName ?? 'unknown',
			credentialType: type,
			credentialId: getCredentialId(nodeCredentials),
			field,
		});

		const rewrittenUrl = rootName
			? `${this.serverUrl}/eval/${encodeURIComponent(rootName)}${pathPrefix}`
			: `${this.serverUrl}${pathPrefix}`;

		return { ...credentials, [field]: rewrittenUrl };
	}

	async updateCredentials(
		nodeCredentials: INodeCredentialsDetails,
		type: string,
		data: ICredentialDataDecryptedObject,
	): Promise<void> {
		return await this.inner.updateCredentials(nodeCredentials, type, data);
	}

	async updateCredentialsOauthTokenData(
		nodeCredentials: INodeCredentialsDetails,
		type: string,
		data: ICredentialDataDecryptedObject,
		additionalData: IWorkflowExecuteAdditionalData,
	): Promise<void> {
		return await this.inner.updateCredentialsOauthTokenData(
			nodeCredentials,
			type,
			data,
			additionalData,
		);
	}

	getCredentialsProperties(type: string): INodeProperties[] {
		return this.inner.getCredentialsProperties(type);
	}

	isCredentialUsableByNode(credentialType: string, nodeType: string): boolean {
		return this.inner.isCredentialUsableByNode(credentialType, nodeType);
	}
}
