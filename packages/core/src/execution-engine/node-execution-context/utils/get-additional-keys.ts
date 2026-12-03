import type {
	IExecutionCaller,
	IRunExecutionData,
	IWorkflowDataProxyAdditionalKeys,
	IWorkflowExecuteAdditionalData,
	WorkflowExecuteMode,
} from 'n8n-workflow';

import { PLACEHOLDER_EMPTY_EXECUTION_ID, WAITING_TOKEN_QUERY_PARAM } from '@/constants';

import { createExecutionCustomData } from './custom-data';
import { getSecretsProxy } from './get-secrets-proxy';

function appendResumeToken(url: string, token: string): string {
	const urlObj = new URL(url);
	urlObj.searchParams.set(WAITING_TOKEN_QUERY_PARAM, token);
	return urlObj.toString();
}

function toNullableString(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

/** Copies only the declared scalar fields so a node cannot mutate `runExecutionData.caller` or read unexpected properties. */
function cloneExecutionCaller(caller: IExecutionCaller): IExecutionCaller {
	return {
		user: {
			id: typeof caller.user.id === 'string' ? caller.user.id : '',
			email: toNullableString(caller.user.email),
			firstName: toNullableString(caller.user.firstName),
			lastName: toNullableString(caller.user.lastName),
		},
		...(typeof caller.client === 'object' &&
			caller.client !== null && {
				client: {
					id: toNullableString(caller.client.id),
					name: toNullableString(caller.client.name),
				},
			}),
	};
}

function hasExecutionCaller(
	runExecutionData: IRunExecutionData | null,
): runExecutionData is IRunExecutionData & { caller: IExecutionCaller } {
	return (
		typeof runExecutionData?.caller === 'object' &&
		runExecutionData.caller !== null &&
		typeof runExecutionData.caller.user === 'object' &&
		runExecutionData.caller.user !== null
	);
}

/** Returns the additional keys for Expressions and Function-Nodes */
export function getAdditionalKeys(
	additionalData: IWorkflowExecuteAdditionalData,
	mode: WorkflowExecuteMode,
	runExecutionData: IRunExecutionData | null,
	options: { isCredential: boolean } = { isCredential: false },
): IWorkflowDataProxyAdditionalKeys {
	const executionId = additionalData.executionId ?? PLACEHOLDER_EMPTY_EXECUTION_ID;

	let resumeUrl = `${additionalData.webhookWaitingBaseUrl}/${executionId}`;
	let resumeFormUrl = `${additionalData.formWaitingBaseUrl}/${executionId}`;
	if (runExecutionData?.resumeToken) {
		resumeUrl = appendResumeToken(resumeUrl, runExecutionData.resumeToken);
		resumeFormUrl = appendResumeToken(resumeFormUrl, runExecutionData.resumeToken);
	}
	return {
		$execution: {
			id: executionId,
			mode: mode === 'manual' ? 'test' : 'production',
			resumeUrl,
			resumeFormUrl,
			customData: runExecutionData
				? createExecutionCustomData({ runExecutionData, mode })
				: undefined,
		},
		// Gated on the value's presence, not on `mode`: sub-workflows of an eval run
		// execute as 'integrated' but inherit evaluationRunId, so they must expose it too.
		$evaluation: additionalData.evaluationRunId
			? { runId: additionalData.evaluationRunId }
			: undefined,
		$caller: hasExecutionCaller(runExecutionData)
			? cloneExecutionCaller(runExecutionData.caller)
			: undefined,
		$vars: additionalData.variables,
		$secrets: options.isCredential ? getSecretsProxy(additionalData) : undefined,

		// Keep these aliases for backward compatibility with existing workflows.
		// oxlint-disable-next-line typescript/no-deprecated
		$executionId: executionId,
		// oxlint-disable-next-line typescript/no-deprecated
		$resumeWebhookUrl: resumeUrl,
	};
}

/**
 * Returns the global additional keys for Expressions
 * without workflow execution context
 * */
export function getNonWorkflowAdditionalKeys(
	additionalData: IWorkflowExecuteAdditionalData,
	options: { secretsEnabled: boolean } = { secretsEnabled: false },
): IWorkflowDataProxyAdditionalKeys {
	return {
		$vars: additionalData.variables,
		$secrets: options.secretsEnabled ? getSecretsProxy(additionalData) : undefined,
	};
}
