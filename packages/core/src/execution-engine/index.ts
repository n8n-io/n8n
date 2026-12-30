import type { SsrfBridge } from '@n8n/backend-network';
import type {
	DataTableProxyProvider,
	DynamicCredentialCheckProxyProvider,
	IExecuteFunctions,
	IExecutionContext,
	IHttpRequestOptions,
	INode,
	INodeExecutionData,
	IRequestOptions,
	IWorkflowSettings,
	OauthJweProxyProvider,
	TrustedSourceDirectory,
} from 'n8n-workflow';

import type { ExecutionLifecycleHooks } from './execution-lifecycle-hooks';
import type { ExternalSecretsProxy } from './external-secrets-proxy';
import type { ModelUsageHooks } from './model-usage-context';

/** Standardized mock HTTP response returned by the eval mock handler. */
export interface EvalMockHttpResponse {
	body: unknown;
	/** A list keeps each value apart, like `set-cookie` in a real response. */
	headers: Record<string, string | string[]>;
	statusCode: number;
}

/**
 * Handler for LLM-based HTTP mocking during evaluation.
 * Receives the fully-built request (after credential auth) and the executing node.
 * Return a full mock response, or `undefined` to pass through to real HTTP.
 */
export type EvalLlmMockHandler = (
	requestOptions: IHttpRequestOptions,
	node: INode,
) => Promise<EvalMockHttpResponse | undefined>;

/** The request that a node sent, in the options of the request helper that the node used. */
export type GuardedRequest =
	| { library: 'axios'; options: IHttpRequestOptions }
	// oxlint-disable-next-line typescript/no-deprecated
	| { library: 'legacy'; options: IRequestOptions };

/**
 * Guard for the requests of one node execution. It gets the request in the shape of a modern
 * request and, as `sent`, in the options the node used: a guard that sends the request on
 * needs these, because the modern shape of a legacy request leaves options out.
 */
export type NodeRequestGuard = (
	requestOptions: IHttpRequestOptions,
	node: INode,
	sent: GuardedRequest,
) => Promise<EvalMockHttpResponse | undefined>;

/**
 * Handler for nodes that the HTTP mock cannot reach during evaluation (SMTP, databases, queues).
 * Return the node's output to use it in place of a real run, or `undefined` to run the node.
 */
export type EvalNodeMockHandler = (
	context: IExecuteFunctions,
) => Promise<INodeExecutionData[][] | undefined>;

declare module 'n8n-workflow' {
	interface IWorkflowExecuteAdditionalData {
		hooks?: ExecutionLifecycleHooks;
		externalSecretsProxy: ExternalSecretsProxy;
		/**
		 * The providerKeys of the external secret connections
		 * that are either global or shared with the project
		 * that owns the credential to decrypt.
		 */
		externalSecretProviderKeysAccessibleByCredential?: Set<string>;
		/** SSRF protection bridge — present only when N8N_SSRF_PROTECTION_ENABLED=true */
		ssrfBridge?: SsrfBridge;
		/**
		 * LLM-based HTTP mock handler for evaluation mode.
		 * When set, HTTP requests from service nodes are intercepted and routed
		 * through this handler instead of making real API calls.
		 * Only set by the eval execution service — never present in normal executions.
		 */
		evalLlmMockHandler?: EvalLlmMockHandler;
		/**
		 * Guard for the requests of the node tools of an agent test chat.
		 * The request helpers ask it just before they send a request, after the credential has signed it.
		 * Return a response to answer the request, or `undefined` to send the request as usual.
		 * It is set for one node execution only, so it never touches other executions.
		 */
		nodeRequestGuard?: NodeRequestGuard;
		/** Eval only: answers for non-HTTP nodes at run time. Never present in normal executions. */
		evalNodeMockHandler?: EvalNodeMockHandler;
		'data-table'?: { dataTableProxyProvider: DataTableProxyProvider };
		'dynamic-credentials'?: { credentialCheckProxy: DynamicCredentialCheckProxyProvider };
		'oauth-jwe'?: { oauthJweProxyProvider: OauthJweProxyProvider };
		'inbound-auth-core'?: { trustedSourceDirectory: TrustedSourceDirectory };
		/** Set by the model usage module when it records model calls. */
		'model-usage'?: ModelUsageHooks;
		// Project ID is currently only added on the additionalData if the user
		// has data table listing permission for that project. We should consider
		// that only data tables belonging to their respective projects are shown.
		dataTableProjectId?: string;
		/**
		 * Execution context for dynamic credential resolution (EE feature).
		 * Contains encrypted credential context that can be decrypted by resolvers.
		 */
		executionContext?: IExecutionContext;
		/**
		 * Workflow settings (EE feature).
		 * Contains workflow-level configuration including credential resolver ID.
		 */
		workflowSettings?: IWorkflowSettings;
		/** Encrypted credential context for a manual editor-triggered execution. */
		encryptedRunnerIdentity?: string;
	}

	interface IWorkflowExecutionDataProcess {
		/**
		 * Invoked by `WorkflowRunner` once `additionalData` is fully built, just
		 * before the workflow runs. Function fields don't survive queue
		 * serialization, so in queue mode `WorkflowRunner` runs a run with this
		 * hook in the calling process instead of on a worker.
		 *
		 * @internal
		 */
		configureAdditionalData?: (
			additionalData: IWorkflowExecuteAdditionalData,
		) => Promise<void> | void;

		/**
		 * Run the workflow in the calling process, also in queue mode. A caller
		 * that already holds a worker slot sets this, so that the run does not
		 * wait in the queue for a slot that the caller itself may be holding.
		 *
		 * @internal
		 */
		runInCurrentProcess?: boolean;
	}
}

export * from './active-workflow-triggers';
export * from './leased-trigger-registry';
export {
	synthesizeBinaryFixture,
	evalCanvasPng,
	buildPdfWithText,
	type FixtureSizeHint,
	type SynthesizeBinaryFixtureOptions,
} from './eval-mock-fixtures';
export { establishExecutionContext } from './execution-context';
export * from './execution-context-hook-registry.service';
export { ExecutionContextService } from './execution-context.service';
export { ExecutionLifecycleHooks } from './execution-lifecycle-hooks';
export { ExternalSecretsProxy, type IExternalSecretsManager } from './external-secrets-proxy';
export type {
	ModelUsageHooks,
	ModelUsageRequest,
	ModelUsageResponseInspector,
} from './model-usage-context';
export type * from './interfaces';
export * from './node-execution-context';
export * from './node-execution-context/utils/execution-metadata';
export { GatewayCreditsBackupRefusedError } from './node-execution-context/utils/request-helpers/gateway-credits-backup';
export { toHttpRequestOptions } from './node-execution-context/utils/request-helpers/request-target';
export { setDefaultNodeRequestGuard } from './node-execution-context/utils/request-helpers/request-guard';
export { NoOpPollJobManager } from './noop-poll-job-manager';
export * from './partial-execution-utils';
export { commitStagedCursor, runPollInStagingScope } from './poll-cursor-hooks';
export { PollJobManager } from './poll-job-manager';
export { PollTriggerExecutor } from './poll-trigger-executor';
export { isEngineRequest } from './requests-response';
export * from './routing-node';
export * from './scheduled-task-manager';
export { TriggersAndPollers } from './triggers-and-pollers';
export type { PollErrorKind, PollTickEventMap } from './triggers-and-pollers';
export * from './workflow-execute';
// Exposed so eval-mode credential helpers (e.g. `EvalMockedCredentialsHelper`)
// can reuse the same schema-driven cred synthesizer the wire-server URL
// rewrite expects. See its `getDecrypted` catch path for the consumer.
export { buildEvalMockCredentials } from './eval-mock-helpers';
