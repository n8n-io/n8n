/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */

/* eslint-disable @typescript-eslint/no-unsafe-call */
import { Logger, isObjectLiteral } from '@n8n/backend-common';
import {
	httpStatusFromError,
	isDnsFailure,
	isHttpRequestError,
	isTransportFailure,
} from '@n8n/backend-network';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { AuthError, UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import get from 'lodash/get';
import { CredentialTestContext, ErrorReporter, ExecuteContext, RoutingNode } from 'n8n-core';
import type {
	ICredentialsDecrypted,
	ICredentialsHelper,
	ICredentialTestFunction,
	ICredentialTestRequestData,
	INode,
	INodeCredentialTestResult,
	INodeExecutionData,
	INodeType,
	IVersionedNodeType,
	ITaskDataConnections,
	ICredentialTestFunctions,
	IExecuteData,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { VersionedNodeType, Workflow, createEmptyRunExecutionData } from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { NodeTypes } from '@/node-types';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';

import { RESPONSE_ERROR_MESSAGES } from '../constants';
import { getExternalSecretExpressionPaths } from '../credentials/external-secrets.utils';
import { createMockNodeTypes } from '../credentials/mock-node-types';
import { CredentialsHelper } from '../credentials-helper';

const { OAUTH2_CREDENTIAL_TEST_SUCCEEDED, OAUTH2_CREDENTIAL_TEST_FAILED } = RESPONSE_ERROR_MESSAGES;

/** What a connection test proves about a stored credential. */
export type ConnectionTestOutcome =
	| { status: 'passed' | 'failed'; message: string }
	/** n8n only checked that an OAuth2 token is stored. */
	| { status: 'token_stored' }
	| {
			status: 'untestable';
			reason: 'no_test' | 'token_on_first_use' | 'end_user_connection';
	  };

// Covers TLS/SSL, protocol, and remaining network error codes not included in
// @n8n/backend-network's isTransportFailure / isDnsFailure sets.
const TLS_OR_PROTOCOL_ERROR_CODE_RE =
	/^(CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_|ERR_(TLS|SSL|NETWORK|SOCKET|BAD_REQUEST|BAD_RESPONSE)|EPROTO|EAI_|EADDR|HPE_)/;

function isPositiveStatusCode(value: unknown): boolean {
	const code = Number(value);
	return Number.isFinite(code) && code > 0;
}

function isExpectedRequestError(error: unknown): boolean {
	return (
		error instanceof UserError ||
		error instanceof AuthError ||
		isHttpRequestError(error) ||
		httpStatusFromError(error) !== undefined ||
		(isRecord(error) &&
			typeof error.code === 'string' &&
			TLS_OR_PROTOCOL_ERROR_CODE_RE.test(error.code))
	);
}

function isExpectedCredentialTestError(error: unknown): boolean {
	// The transport and DNS guards already follow causes.
	if (isExpectedRequestError(error) || isTransportFailure(error) || isDnsFailure(error)) {
		return true;
	}
	// Stryker disable next-line ConditionalExpression: Non-null primitives also fall through without a routing status.
	if (!isRecord(error)) return false;

	const { cause, context, httpCode } = error;
	return (
		isExpectedRequestError(cause) ||
		isPositiveStatusCode(httpCode) ||
		(isRecord(context) && isRecord(context.data) && isPositiveStatusCode(context.data.status))
	);
}

/** Auth-probe green verdict: states what a 2xx proves without claiming the
 *  key was verified — some services answer 2xx regardless of the credential. */
export const AUTH_PROBE_ACCEPTED_MESSAGE = 'The service accepted the credential.';

/**
 * The three-state auth-probe verdict: 'accepted' (the service took the
 * credential), 'rejected' (explicit 401/403 auth rejection), 'unverified'
 * (anything else proves nothing about the credential).
 */
export type CredentialAuthProbeOutcome = 'accepted' | 'rejected' | 'unverified';

export type CredentialAuthProbeResult = INodeCredentialTestResult & {
	outcome: CredentialAuthProbeOutcome;
};

@Service()
export class CredentialsTester {
	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly credentialTypes: CredentialTypes,
		private readonly nodeTypes: NodeTypes,
		private readonly credentialsHelper: CredentialsHelper,
	) {}

	private static hasAccessToken(credentialsDecrypted: ICredentialsDecrypted) {
		const oauthTokenData = credentialsDecrypted?.data?.oauthTokenData;

		if (!isObjectLiteral(oauthTokenData)) return false;

		return 'access_token' in oauthTokenData;
	}

	private static async oauth2CredTest(
		this: ICredentialTestFunctions,
		cred: ICredentialsDecrypted,
	): Promise<INodeCredentialTestResult> {
		return CredentialsTester.hasAccessToken(cred)
			? {
					status: 'OK',
					message: OAUTH2_CREDENTIAL_TEST_SUCCEEDED,
				}
			: {
					status: 'Error',
					message: OAUTH2_CREDENTIAL_TEST_FAILED,
				};
	}

	getCredentialTestFunction(
		credentialType: string,
	): ICredentialTestFunction | ICredentialTestRequestData | undefined {
		// Check if test is defined on credentials
		const type = this.credentialTypes.getByName(credentialType);
		if (typeof type.test === 'function') {
			return type.test;
		}
		if (type.test) {
			return {
				testRequest: type.test,
			};
		}

		const supportedNodes = this.credentialTypes.getSupportedNodes(credentialType);
		for (const nodeName of supportedNodes) {
			// Tool generation appends synthetic `…Tool` variants to `supportedNodes`, but
			// `getByName` only resolves nodes that exist on disk. Skip what it can't load:
			// a variant declares no test of its own, and the base node it was derived from
			// is in this same list.
			let node: INodeType | IVersionedNodeType;
			try {
				node = this.nodeTypes.getByName(nodeName);
			} catch {
				continue;
			}

			// Always set to an array even if node is not versioned to not having
			// to duplicate the logic
			const allNodeTypes: INodeType[] = [];
			if (node instanceof VersionedNodeType) {
				// Node is versioned
				allNodeTypes.push.apply(allNodeTypes, Object.values(node.nodeVersions));
			} else {
				// Node is not versioned
				allNodeTypes.push(node as INodeType);
			}

			// Check each of the node versions for credential tests
			for (const nodeType of allNodeTypes) {
				// Check each of teh credentials
				for (const { name, testedBy } of nodeType.description.credentials ?? []) {
					if (
						name === credentialType &&
						(this.credentialTypes.getParentTypes(name).includes('oAuth2Api') ||
							name === 'oAuth2Api')
					) {
						return CredentialsTester.oauth2CredTest;
					}

					if (name === credentialType && !!testedBy) {
						if (typeof testedBy === 'string') {
							if (node instanceof VersionedNodeType) {
								// The node is versioned. So check all versions for test function
								// starting with the latest
								const versions = Object.keys(node.nodeVersions).sort().reverse();
								for (const version of versions) {
									const versionedNode = node.nodeVersions[parseInt(version, 10)];
									const credentialTest = versionedNode.methods?.credentialTest;
									if (credentialTest && testedBy in credentialTest) {
										return credentialTest[testedBy];
									}
								}
							}
							// Test is defined as string which links to a function
							return (node as unknown as INodeType).methods?.credentialTest![testedBy];
						}

						// Test is defined as JSON with a definition for the request to make
						return {
							nodeType,
							testRequest: testedBy,
						};
					}
				}
			}
		}

		return undefined;
	}

	private redactSecrets(
		message: string,
		credentialsData: ICredentialsDecrypted['data'],
		secretPaths: string[],
	): string {
		if (secretPaths.length === 0) {
			return message;
		}
		const updatedSecrets = secretPaths
			.map((path) => get(credentialsData, path))
			.filter((value) => value !== undefined);

		updatedSecrets.forEach((value) => {
			message = message.replaceAll(value.toString(), `*****${value.toString().slice(-3)}`);
		});
		return message;
	}

	/** Resolve overwrites/defaults onto the decrypted data; returns the secret paths for redaction. */
	private async prepareCredentialsForTest(
		userId: User['id'],
		credentialType: string,
		credentialsDecrypted: ICredentialsDecrypted,
	): Promise<{
		baseAdditionalData: IWorkflowExecuteAdditionalData;
		credentialsDataSecretKeys: string[];
	}> {
		const baseAdditionalData = await WorkflowExecuteAdditionalData.getBase({
			userId,
			projectId: credentialsDecrypted.homeProject?.id,
		});

		let credentialsDataSecretKeys: string[] = [];
		if (credentialsDecrypted.data) {
			// Keep all credentials data keys which have a secret value
			credentialsDataSecretKeys = getExternalSecretExpressionPaths(credentialsDecrypted.data);
			await this.credentialsHelper.limitExternalSecretProvidersToCredentialProject(
				baseAdditionalData,
				credentialsDecrypted.id,
			);
			credentialsDecrypted.data = await this.credentialsHelper.applyDefaultsAndOverwrites(
				baseAdditionalData,
				credentialsDecrypted.data,
				credentialType,
				'internal',
				undefined,
				undefined,
			);
		}

		return { baseAdditionalData, credentialsDataSecretKeys };
	}

	/**
	 * Test a credential against an ad-hoc URL when its type declares no test of
	 * its own (generic auth types like httpHeaderAuth). The credential is applied
	 * through its `authenticate` definition — the same way the HTTP Request node
	 * sends it — and only 401/403 count as rejection: any other response means
	 * the endpoint accepted the credential (it may still dislike the method or
	 * path), and an unreachable service is inconclusive rather than a failure.
	 */
	async probeCredentialAuth(
		userId: User['id'],
		credentialType: string,
		credentialsDecrypted: ICredentialsDecrypted,
		targetUrl: string,
		options: { acceptedStatusCodes?: number[]; allowedDomains?: string } = {},
	): Promise<CredentialAuthProbeResult> {
		try {
			await this.prepareCredentialsForTest(userId, credentialType, credentialsDecrypted);
		} catch (error) {
			this.logger.debug('Credential auth probe failed', error);
			return {
				status: 'Error',
				message: error.message.toString(),
				outcome: 'unverified',
			};
		}

		const result = await this.runRequestTest(
			userId,
			credentialType,
			credentialsDecrypted,
			{
				testRequest: {
					request: {
						url: targetUrl,
						method: 'GET',
						...(options.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
					},
				},
			},
			'authProbe',
			options.acceptedStatusCodes,
		);
		// Probe requests carry no test rules, so every reachable path stamps an
		// outcome — the fallback makes the required field structural, not asserted.
		return { ...result, outcome: result.outcome ?? 'unverified' };
	}

	async testCredentials(
		userId: User['id'],
		credentialType: string,
		credentialsDecrypted: ICredentialsDecrypted,
	): Promise<INodeCredentialTestResult> {
		const credentialTestFunction = this.getCredentialTestFunction(credentialType);
		if (credentialTestFunction === undefined) {
			return {
				status: 'Error',
				message: 'No testing function found for this credential.',
			};
		}

		let credentialsDataSecretKeys: string[] = [];
		let baseAdditionalData: IWorkflowExecuteAdditionalData;
		try {
			({ baseAdditionalData, credentialsDataSecretKeys } = await this.prepareCredentialsForTest(
				userId,
				credentialType,
				credentialsDecrypted,
			));
		} catch (error) {
			this.logger.debug('Credential test failed', error);
			return {
				status: 'Error',
				message: error.message.toString(),
			};
		}

		if (typeof credentialTestFunction === 'function') {
			// The credentials get tested via a function.
			// Pass the base additional data so the test's HTTP requests honour the
			// egress policy carried by its SSRF bridge.
			const context = new CredentialTestContext(baseAdditionalData);
			const functionResult = credentialTestFunction.call(context, credentialsDecrypted);
			if (functionResult instanceof Promise) {
				const result = await functionResult;
				if (typeof result?.message === 'string') {
					// Anonymize secret values in the error message
					result.message = this.redactSecrets(
						result.message,
						credentialsDecrypted.data,
						credentialsDataSecretKeys,
					);
				}
				return result;
			}
			return functionResult;
		}

		// Credentials get tested via request instructions
		return await this.runRequestTest(
			userId,
			credentialType,
			credentialsDecrypted,
			credentialTestFunction,
			'default',
		);
	}

	/** Runs `testCredentials` and reports what the result proves, not only OK or Error. */
	async testConnection(
		userId: User['id'],
		credentialType: string,
		credentialsDecrypted: ICredentialsDecrypted,
	): Promise<ConnectionTestOutcome> {
		const testFunction = this.getCredentialTestFunction(credentialType);
		if (testFunction === undefined) return { status: 'untestable', reason: 'no_test' };

		const { status, message } = await this.testCredentials(
			userId,
			credentialType,
			credentialsDecrypted,
		);

		if (testFunction === CredentialsTester.oauth2CredTest) {
			if (status === 'OK') return { status: 'token_stored' };

			// This grant needs no sign-in: n8n gets the token when a node first uses the credential.
			// `testCredentials` put the default grant type into the data. The message check keeps
			// other errors, such as a secret that n8n cannot resolve, as failures.
			if (
				message === OAUTH2_CREDENTIAL_TEST_FAILED &&
				credentialsDecrypted.data?.grantType === 'clientCredentials'
			) {
				return { status: 'untestable', reason: 'token_on_first_use' };
			}
		}

		return { status: status === 'OK' ? 'passed' : 'failed', message };
	}

	/**
	 * Decide an auth-probe outcome from a failed probe request. The routing
	 * engine wraps HTTP failures in NodeApiError — the status lives in the
	 * string `httpCode` (and `context.data.status`), NOT in `cause.response`,
	 * which only appears on raw axios errors. Verdicts: 401/403 (minus
	 * service-declared accepted codes) is an auth rejection; any other failure
	 * (404/405 on a wrong test URL, transport errors, …) proves nothing about
	 * the credential, so it must never render as success — report it as
	 * unverifiable instead of a false green check. The probe runs after the
	 * credential is saved, so an Error verdict never blocks the save.
	 */
	private resolveAuthProbeVerdict(
		error: {
			message?: unknown;
			httpCode?: unknown;
			context?: { data?: { status?: unknown } };
			cause?: { response?: { status?: unknown }; code?: unknown };
		},
		acceptedStatusCodes?: number[],
	): CredentialAuthProbeResult {
		const statusCode =
			Number(error.httpCode) ||
			Number(error.context?.data?.status) ||
			Number(error.cause?.response?.status) ||
			undefined;

		if (statusCode === 401 || statusCode === 403) {
			if (!acceptedStatusCodes?.includes(statusCode)) {
				return {
					status: 'Error',
					message: `The service rejected the credential (HTTP ${statusCode}). Check the key and try again.`,
					outcome: 'rejected',
				};
			}
			// The service is documented to answer this code to a valid GET — the
			// probe can't tell valid from invalid here, so don't overclaim.
			return { status: 'OK', message: AUTH_PROBE_ACCEPTED_MESSAGE, outcome: 'accepted' };
		}

		if (statusCode) {
			return {
				status: 'Error',
				message: `The test URL answered HTTP ${statusCode}, so the credential could not be verified. The test URL may be wrong — it must be a read-only endpoint that answers an authenticated GET.`,
				outcome: 'unverified',
			};
		}

		if (typeof error.message === 'string' && !error.cause?.code) {
			return { status: 'Error', message: error.message, outcome: 'unverified' };
		}

		this.logger.debug('Credential auth probe inconclusive', error);
		return {
			status: 'Error',
			message: 'Could not reach the test URL to verify the credential.',
			outcome: 'unverified',
		};
	}

	/**
	 * Execute a request-based credential test through the declarative routing
	 * engine. The `authProbe` verdict treats 401/403 as rejection, 2xx as
	 * success, and everything else (wrong test URL, unreachable service) as
	 * unverifiable — used for ad-hoc probes of generic credentials against a
	 * known endpoint. Only the rules-driven return paths skip the `outcome`
	 * stamp; `probeCredentialAuth` defaults those to 'unverified'.
	 */
	// eslint-disable-next-line complexity
	private async runRequestTest(
		userId: User['id'],
		credentialType: string,
		credentialsDecrypted: ICredentialsDecrypted,
		credentialTestFunction: ICredentialTestRequestData,
		verdict: 'default' | 'authProbe',
		acceptedStatusCodes?: number[],
	): Promise<INodeCredentialTestResult & { outcome?: CredentialAuthProbeOutcome }> {
		// TODO: Temp workflows get created at multiple locations (for example also LoadNodeParameterOptions),
		//       check if some of them are identical enough that it can be combined

		let nodeType: INodeType;
		if (credentialTestFunction.nodeType) {
			nodeType = credentialTestFunction.nodeType;
		} else {
			nodeType = this.nodeTypes.getByNameAndVersion('n8n-nodes-base.noOp');
		}

		const node: INode = {
			id: 'temp',
			parameters: {},
			name: 'Temp-Node',
			type: nodeType.description.name,
			typeVersion: Array.isArray(nodeType.description.version)
				? nodeType.description.version.slice(-1)[0]
				: nodeType.description.version,
			position: [0, 0],
			credentials: {
				[credentialType]: {
					id: credentialsDecrypted.id,
					name: credentialsDecrypted.name,
				},
			},
		};

		const workflowData = {
			nodes: [node],
			connections: {},
		};

		const nodeTypeCopy: INodeType = {
			description: {
				...nodeType.description,
				credentials: [
					{
						name: credentialType,
						required: true,
					},
				],
				properties: [
					{
						displayName: 'Temp',
						name: 'temp',
						type: 'string',
						routing: {
							request: credentialTestFunction.testRequest.request,
						},
						default: '',
					},
				],
			},
		};

		// One registry per test run. Request tests run concurrently and most of
		// them register under the same `noOp` name, so a shared registry let one
		// run overwrite another's node type and remove it before that run read it.
		const { nodesData, nodeTypes } = createMockNodeTypes();
		nodesData[nodeTypeCopy.description.name] = {
			sourcePath: '',
			type: nodeTypeCopy,
		};

		const workflow = new Workflow({
			nodes: workflowData.nodes,
			connections: workflowData.connections,
			active: false,
			nodeTypes,
		});

		const mode = 'internal';
		const runIndex = 0;
		const inputData: ITaskDataConnections = {
			main: [[{ json: {} }]],
		};
		const connectionInputData: INodeExecutionData[] = [];
		const runExecutionData = createEmptyRunExecutionData();

		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			userId,
			projectId: credentialsDecrypted.homeProject?.id,
			currentNodeParameters: node.parameters,
		});
		// OAuth1/OAuth2 helpers re-read the stored credential by id via credentialsHelper.getDecrypted.
		// Serve the posted data instead; every other method runs on the real singleton, including the
		// token write-back (it must keep persisting rotated refresh tokens).
		// Raw reads come only from the OAuth2 refresh race check, which must see the stored token so
		// a refresh already done by another process is reused rather than repeated.
		// An expirable credential caches the token its `preAuthentication` minted. The test must
		// prove the posted key still mints one, so it forces that exchange instead of sending the
		// cached token: the generic refresh-and-resend only runs on a 401, and a service that
		// answers an expired session with another status would fail a valid credential. The
		// minted token serves the test request only. The helper gets a node without credentials,
		// so the stored credential never receives a token minted from posted, unsaved values.
		const storedCredentialsHelper = additionalData.credentialsHelper;
		const getDecrypted: ICredentialsHelper['getDecrypted'] = async (
			data,
			nodeCredentials,
			type,
			mode,
			executeData,
			raw,
			...rest
		) =>
			raw
				? await storedCredentialsHelper.getDecrypted(
						data,
						nodeCredentials,
						type,
						mode,
						executeData,
						raw,
						...rest,
					)
				: (credentialsDecrypted.data ?? {});
		const preAuthentication: ICredentialsHelper['preAuthentication'] = async (
			helpers,
			credentials,
			type,
			testNode,
		) =>
			await storedCredentialsHelper.preAuthentication(
				helpers,
				credentials,
				type,
				{ ...testNode, credentials: undefined },
				true,
			);
		additionalData.credentialsHelper = new Proxy(storedCredentialsHelper, {
			get(target, prop) {
				if (prop === 'getDecrypted') return getDecrypted;
				if (prop === 'preAuthentication') return preAuthentication;
				const value = Reflect.get(target, prop);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});

		const executeData: IExecuteData = { node, data: {}, source: null };
		const executeFunctions = new ExecuteContext(
			workflow,
			node,
			additionalData,
			mode,
			runExecutionData,
			runIndex,
			connectionInputData,
			inputData,
			executeData,
			[],
		);
		const routingNode = new RoutingNode(executeFunctions, nodeTypeCopy, credentialsDecrypted);

		let response: INodeExecutionData[][] | null | undefined;
		try {
			await workflow.expression.acquireIsolate();
			response = await routingNode.runNode();
		} catch (error) {
			if (!isExpectedCredentialTestError(error)) {
				this.errorReporter.error(error);
			}
			if (verdict === 'authProbe') {
				return this.resolveAuthProbeVerdict(error, acceptedStatusCodes);
			}
			// Do not fail any requests to allow custom error messages and
			// make logic easier
			if (error.cause?.response) {
				const errorResponseData = {
					statusCode: error.cause.response.status,
					statusMessage: error.cause.response.statusText,
				};

				if (credentialTestFunction.testRequest.rules) {
					// Special testing rules are defined so check all in order
					for (const rule of credentialTestFunction.testRequest.rules) {
						if (rule.type === 'responseCode') {
							if (errorResponseData.statusCode === rule.properties.value) {
								return {
									status: 'Error',
									message: rule.properties.message,
								};
							}
						}
					}
				}

				if (errorResponseData.statusCode < 199 || errorResponseData.statusCode > 299) {
					// All requests with response codes that are not 2xx are treated by default as failed
					return {
						status: 'Error',
						message:
							errorResponseData.statusMessage ||
							`Received HTTP status code: ${errorResponseData.statusCode}`,
					};
				}
			} else if (error.cause?.code) {
				return {
					status: 'Error',
					message: error.cause.code,
				};
			}
			this.logger.debug('Credential test failed', error);
			return {
				status: 'Error',
				message: error.message.toString(),
			};
		} finally {
			await workflow.expression.releaseIsolate();
		}

		if (
			credentialTestFunction.testRequest.rules &&
			Array.isArray(credentialTestFunction.testRequest.rules)
		) {
			// Special testing rules are defined so check all in order
			for (const rule of credentialTestFunction.testRequest.rules) {
				if (rule.type === 'responseSuccessBody') {
					const responseData = response![0][0].json;
					if (get(responseData, rule.properties.key) === rule.properties.value) {
						return {
							status: 'Error',
							message: rule.properties.message,
						};
					}
				}
			}
		}

		if (verdict === 'authProbe') {
			// A 2xx proves the service accepted the request carrying the credential.
			// For auth-enforcing test URLs that is verification; for endpoints that
			// answer 2xx regardless (no auth required, or errors signalled in the
			// body) it is not — the probe can't tell them apart, so the copy states
			// what happened instead of claiming the key was verified.
			return {
				status: 'OK',
				message: AUTH_PROBE_ACCEPTED_MESSAGE,
				outcome: 'accepted',
			};
		}

		return {
			status: 'OK',
			message: 'Connection successful!',
		};
	}
}
