/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import { removeEmptyBody } from '@n8n/backend-network';
import type {
	IAdditionalCredentialOptions,
	IAllExecuteFunctions,
	ICredentialAuthenticateContext,
	ICredentialDataDecryptedObject,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
	INode,
	IRunExecutionData,
	LegacyRequestOptions,
	IWorkflowExecuteAdditionalData,
	WithRequestTarget,
	Workflow,
} from 'n8n-workflow';
import {
	ExecutionBaseError,
	hasPolicyRefusalMarker,
	NodeApiError,
	NodeOperationError,
} from 'n8n-workflow';
import { Readable } from 'node:stream';

import {
	callEvalMockHandler,
	normalizeLegacyRequest,
	resolveEvalMockRequestUrl,
} from '@/execution-engine/eval-mock-helpers';

import { getCredentialTypeOverride } from '../credential-type-override';
import { proxyRequestToAxios } from './legacy-request-adapter';
import {
	hasSingleUseBody,
	isTokenExpiryInFuture,
	isTokenExpiredStatusCode,
	requestOAuth1,
	requestOAuth2,
} from './oauth';
import { sendHttpRequest } from './outbound-request';
import { toHttpRequestOptions, toLegacyRequestOptions } from './request-target';

/**
 * Whether a failed request earns the generic `preAuthentication` refresh-and-resend. Only the
 * statuses in `preAuthenticationRetryStatusCode` (default 401) do; an explicit list replaces the
 * default. A 401 means the server rejected the token, so it skips the expiry gate. Any other
 * configured status can be ambiguous (a gateway that answers 404 both for an expired token and for
 * a resource that does not exist), so `skipPreAuthenticationRetryWhileTokenIsFresh` lets a caller
 * gate those on the expiry the credential stored in `n8n_expires_at`, instead of paying a token
 * exchange and a credential write per missing resource. An absent or unparsable expiry still
 * retries.
 */
function shouldRetryAfterPreAuthentication(
	status: unknown,
	credentials: ICredentialDataDecryptedObject,
	options?: IAdditionalCredentialOptions,
): boolean {
	if (!isTokenExpiredStatusCode(status, options?.preAuthenticationRetryStatusCode ?? 401)) {
		return false;
	}
	if (status === 401 || options?.skipPreAuthenticationRetryWhileTokenIsFresh !== true) return true;
	return !isTokenExpiryInFuture(credentials.n8n_expires_at);
}

function getRunExecutionData(executeFunctions: IAllExecuteFunctions): IRunExecutionData | null {
	// Every node context has `runExecutionData`, but the public function types do not show it.
	if (!('runExecutionData' in executeFunctions)) return null;
	const { runExecutionData } = executeFunctions;
	return isRunExecutionData(runExecutionData) ? runExecutionData : null;
}

function isRunExecutionData(value: unknown): value is IRunExecutionData {
	return typeof value === 'object' && value !== null && 'resultData' in value;
}

/**
 * The context for a function `authenticate`. Every type can read runtime credentials,
 * as node code can. Only the override type can write them: a write changes the
 * credential that later requests use, so only code that the operator chose may do it.
 */
export function buildAuthenticateContext(
	executeFunctions: IAllExecuteFunctions,
	credentialsType: string,
	workflow: Workflow,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
): ICredentialAuthenticateContext {
	const runExecutionData = getRunExecutionData(executeFunctions);
	const runtimeData = runExecutionData?.executionData?.runtimeData;
	const canSet = credentialsType === getCredentialTypeOverride();

	return {
		workflowId: workflow.id,
		nodeId: node.id,
		nodeType: node.type,
		executionId: executeFunctions.getExecutionId(),
		parentExecutionId: runtimeData?.parentExecutionId,
		getRuntimeCredential: async (alias) =>
			runExecutionData
				? await additionalData.getRuntimeCredential(runExecutionData, alias)
				: undefined,
		setRuntimeCredential: canSet
			? async (alias, value) => {
					if (!runExecutionData) return;
					await additionalData.setRuntimeCredential(runExecutionData, alias, value);
				}
			: undefined,
	};
}

export async function httpRequestWithAuthentication(
	this: IAllExecuteFunctions,
	credentialsType: string,
	requestOptions: IHttpRequestOptions | WithRequestTarget<IHttpRequestOptions>,
	workflow: Workflow,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	additionalCredentialOptions?: IAdditionalCredentialOptions,
) {
	requestOptions = toHttpRequestOptions(requestOptions);
	removeEmptyBody(requestOptions);

	// Cancel this request on execution cancellation
	if ('getExecutionCancelSignal' in this) {
		requestOptions.abortSignal = this.getExecutionCancelSignal();
	}

	let credentialsDecrypted: ICredentialDataDecryptedObject | undefined;
	let requestSent = false;

	// Eval LLM mock: intercept before credential auth and OAuth signing
	if (additionalData.evalLlmMockHandler) {
		const evalMockResponse = await callEvalMockHandler(
			additionalData.evalLlmMockHandler,
			resolveEvalMockRequestUrl(requestOptions, credentialsType),
			node,
			requestOptions.returnFullResponse,
		);
		if (evalMockResponse !== undefined) return evalMockResponse;
	}

	try {
		const parentTypes = additionalData.credentialsHelper.getParentTypes(credentialsType);

		if (credentialsType === 'oAuth1Api' || parentTypes.includes('oAuth1Api')) {
			// oxlint-disable-next-line typescript/no-deprecated
			return await requestOAuth1.call(this, credentialsType, requestOptions, true);
		}
		if (credentialsType === 'oAuth2Api' || parentTypes.includes('oAuth2Api')) {
			// oxlint-disable-next-line typescript/no-deprecated
			return await requestOAuth2.call(
				this,
				credentialsType,
				requestOptions,
				node,
				additionalData,
				additionalCredentialOptions?.oauth2,
				true,
			);
		}

		if (additionalCredentialOptions?.credentialsDecrypted) {
			credentialsDecrypted = additionalCredentialOptions.credentialsDecrypted.data;
		} else {
			credentialsDecrypted =
				await this.getCredentials<ICredentialDataDecryptedObject>(credentialsType);
		}

		if (credentialsDecrypted === undefined) {
			throw new NodeOperationError(
				node,
				`Node "${node.name}" does not have any credentials of type "${credentialsType}" set`,
				{ level: 'warning' },
			);
		}

		const data = await additionalData.credentialsHelper.preAuthentication(
			{ helpers: this.helpers },
			credentialsDecrypted,
			credentialsType,
			node,
			false,
		);

		if (data) {
			// make the updated property in the credentials
			// available to the authenticate method
			Object.assign(credentialsDecrypted, data);
		}

		requestOptions = await additionalData.credentialsHelper.authenticate(
			credentialsDecrypted,
			credentialsType,
			requestOptions,
			workflow,
			node,
			buildAuthenticateContext(this, credentialsType, workflow, node, additionalData),
		);
		requestSent = true;
		return await sendHttpRequest(requestOptions, additionalData, node);
	} catch (error) {
		// Keep the policy reason visible instead of reporting it as a failed API call.
		if (hasPolicyRefusalMarker(error)) throw error;

		// if there is a pre authorization method defined and
		// the method failed due to unauthorized request
		if (
			additionalData.credentialsHelper.preAuthentication !== undefined &&
			// OAuth 401s are already retried inside requestOAuth1/2 and leave
			// credentialsDecrypted unset; with nothing refreshed, resending the same
			// request (possibly with a consumed single-use body) could only fail again
			credentialsDecrypted !== undefined &&
			shouldRetryAfterPreAuthentication(
				error.response?.status,
				credentialsDecrypted,
				additionalCredentialOptions,
			)
		) {
			try {
				// try to refresh the credentials
				const data = await additionalData.credentialsHelper.preAuthentication(
					{ helpers: this.helpers },
					credentialsDecrypted,
					credentialsType,
					node,
					true,
				);

				if (data) {
					// make the updated property in the credentials
					// available to the authenticate method
					Object.assign(credentialsDecrypted, data);
				}

				if (requestSent && hasSingleUseBody(requestOptions)) {
					this.logger.warn(
						`Request for credential type "${credentialsType}" was not retried after refreshing the credential: its multipart/stream body was consumed by the first attempt and cannot be sent again. Surfacing the original error instead.`,
					);
					throw new NodeApiError(this.getNode(), error);
				}

				requestOptions = await additionalData.credentialsHelper.authenticate(
					credentialsDecrypted,
					credentialsType,
					requestOptions,
					workflow,
					node,
					buildAuthenticateContext(this, credentialsType, workflow, node, additionalData),
				);
				return await sendHttpRequest(requestOptions, additionalData, node);
			} catch (error) {
				throw new NodeApiError(this.getNode(), error);
			}
		}

		throw new NodeApiError(this.getNode(), error);
	}
}

/** @deprecated use httpRequestWithAuthentication */
export async function requestWithAuthentication(
	this: IAllExecuteFunctions,
	credentialsType: string,
	requestOptions: LegacyRequestOptions,
	workflow: Workflow,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	additionalCredentialOptions?: IAdditionalCredentialOptions,
	itemIndex?: number,
) {
	requestOptions = toLegacyRequestOptions(requestOptions);
	removeEmptyBody(requestOptions);

	let credentialsDecrypted: ICredentialDataDecryptedObject | undefined;
	let requestSent = false;
	let response: IN8nHttpFullResponse | undefined;

	const refreshAndResend = async (surfaceOriginal: () => unknown) => {
		try {
			if (credentialsDecrypted === undefined) return surfaceOriginal();

			const data = await additionalData.credentialsHelper.preAuthentication(
				{ helpers: this.helpers },
				credentialsDecrypted,
				credentialsType,
				node,
				true,
			);
			if (!data) return surfaceOriginal();

			Object.assign(credentialsDecrypted, data);
			if (requestSent && hasSingleUseBody(requestOptions)) {
				this.logger.warn(
					`Request for credential type "${credentialsType}" was not retried after refreshing the credential: its multipart/stream body was consumed by the first attempt and cannot be sent again. Surfacing the original response instead.`,
				);
				return surfaceOriginal();
			}
			if (response?.body instanceof Readable) response.body.destroy();
			requestOptions = await additionalData.credentialsHelper.authenticate(
				credentialsDecrypted,
				credentialsType,
				requestOptions as IHttpRequestOptions,
				workflow,
				node,
				buildAuthenticateContext(this, credentialsType, workflow, node, additionalData),
			);
			// oxlint-disable-next-line typescript/no-deprecated
			return await proxyRequestToAxios(workflow, additionalData, node, requestOptions);
		} catch (error) {
			if (error instanceof ExecutionBaseError || hasPolicyRefusalMarker(error)) throw error;
			throw new NodeApiError(this.getNode(), error);
		}
	};

	// Eval LLM mock: intercept before credential auth and OAuth signing (legacy path)
	if (additionalData.evalLlmMockHandler) {
		const evalMockResponse = await callEvalMockHandler(
			additionalData.evalLlmMockHandler,
			normalizeLegacyRequest(resolveEvalMockRequestUrl(requestOptions, credentialsType)),
			node,
			requestOptions.resolveWithFullResponse,
			'legacy',
		);
		if (evalMockResponse !== undefined) return evalMockResponse;
	}

	try {
		const parentTypes = additionalData.credentialsHelper.getParentTypes(credentialsType);

		if (credentialsType === 'oAuth1Api' || parentTypes.includes('oAuth1Api')) {
			// oxlint-disable-next-line typescript/no-deprecated
			return await requestOAuth1.call(this, credentialsType, requestOptions, false);
		}
		if (credentialsType === 'oAuth2Api' || parentTypes.includes('oAuth2Api')) {
			// oxlint-disable-next-line typescript/no-deprecated
			return await requestOAuth2.call(
				this,
				credentialsType,
				requestOptions,
				node,
				additionalData,
				additionalCredentialOptions?.oauth2,
				false,
			);
		}

		if (additionalCredentialOptions?.credentialsDecrypted) {
			credentialsDecrypted = additionalCredentialOptions.credentialsDecrypted.data;
		} else {
			credentialsDecrypted = await this.getCredentials<ICredentialDataDecryptedObject>(
				credentialsType,
				itemIndex,
			);
		}

		if (credentialsDecrypted === undefined) {
			throw new NodeOperationError(
				node,
				`Node "${node.name}" does not have any credentials of type "${credentialsType}" set`,
				{ level: 'warning' },
			);
		}

		const data = await additionalData.credentialsHelper.preAuthentication(
			{ helpers: this.helpers },
			credentialsDecrypted,
			credentialsType,
			node,
			false,
		);

		if (data) {
			// make the updated property in the credentials
			// available to the authenticate method
			Object.assign(credentialsDecrypted, data);
		}

		requestOptions = await additionalData.credentialsHelper.authenticate(
			credentialsDecrypted,
			credentialsType,
			requestOptions as IHttpRequestOptions,
			workflow,
			node,
			buildAuthenticateContext(this, credentialsType, workflow, node, additionalData),
		);
		requestSent = true;
		if (requestOptions.simple === false) {
			// Read the status even when the caller only wants the body.
			// oxlint-disable-next-line typescript/no-deprecated
			response = await proxyRequestToAxios(workflow, additionalData, node, {
				...requestOptions,
				resolveWithFullResponse: true,
			});
		} else {
			// oxlint-disable-next-line typescript/no-deprecated
			return await proxyRequestToAxios(workflow, additionalData, node, requestOptions);
		}
	} catch (error) {
		return await refreshAndResend(() => {
			throw error;
		});
	}

	const result = requestOptions.resolveWithFullResponse ? response : response?.body;
	if (
		credentialsDecrypted !== undefined &&
		shouldRetryAfterPreAuthentication(
			response?.statusCode,
			credentialsDecrypted,
			additionalCredentialOptions,
		)
	) {
		return await refreshAndResend(() => result);
	}
	return result;
}
