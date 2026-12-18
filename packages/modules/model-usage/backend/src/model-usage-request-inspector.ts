import {
	createModelUsageRecord,
	createUsageReader,
	credentialFromNode,
	detectModelCall,
	parseProviderUsage,
	providerFromCredential,
	providerFromCredentials,
	type DetectedModelCall,
	type ModelUsageSink,
	type ParsedUsage,
	type UsageReader,
	type UsageReaderOptions,
} from '@n8n/ai-utilities/model-usage';
import type { ModelUsageRequest, ModelUsageResponseInspector } from 'n8n-core';

/** The media types of the streams that can hold usage. Other streams stay as they are. */
const USAGE_STREAM_TYPES = [
	'text/event-stream',
	// Ollama streams one JSON object per line.
	'application/x-ndjson',
	'application/json',
	// AWS Bedrock streams binary event frames.
	'application/vnd.amazon.eventstream',
];

/** Takes the records of model calls, and counts the calls whose response held no usage. */
export interface ModelCallRecorder extends ModelUsageSink {
	countCallWithoutUsage(apiFormat: string): void;
}

/** Vertex AI serves Anthropic models on its own path, as a host with its own prices. */
const VERTEX_ANTHROPIC_PATH = /\/publishers\/anthropic\/models\//;

/** Vertex AI serves Gemini models on this path. A service account credential names no host. */
const VERTEX_GOOGLE_PATH = /\/publishers\/google\/models\//;

/** Azure OpenAI serves deployments on this path, also when a generic credential pays. */
const AZURE_DEPLOYMENT_PATH = /\/openai\/deployments\//;

const isBedrock = (call: DetectedModelCall) =>
	call.format === 'bedrock-converse' || call.format === 'bedrock-invoke';

const isVertexAnthropic = (request: ModelUsageRequest, call: DetectedModelCall) =>
	call.format === 'anthropic' && VERTEX_ANTHROPIC_PATH.test(request.url);

/**
 * The host that bills the call. Bedrock always bills its calls, also the ones in the Anthropic
 * format. Many providers answer in the OpenAI format, so the node credential names the host better
 * than the response does: a DeepSeek credential means `deepseek`.
 */
function billedProvider(request: ModelUsageRequest, call: DetectedModelCall, usage: ParsedUsage) {
	if (isBedrock(call)) return 'aws-bedrock';
	if (isVertexAnthropic(request, call)) return 'google-vertex-anthropic';
	if (VERTEX_GOOGLE_PATH.test(request.url)) return 'google-vertex';
	if (AZURE_DEPLOYMENT_PATH.test(request.url)) return 'azure-openai';
	return (
		providerFromCredential(request.credentialType) ??
		providerFromCredentials(request.credentialTypes) ??
		usage.provider
	);
}

/**
 * The model that the host prices. Bedrock and Vertex AI list Claude under the ID of the path, such
 * as `anthropic.claude-3-5-sonnet-20240620-v1:0`, while the response names the Anthropic ID.
 */
function billedModel(request: ModelUsageRequest, call: DetectedModelCall, usage: ParsedUsage) {
	if (isBedrock(call) || isVertexAnthropic(request, call)) {
		return call.model ?? usage.model ?? 'unknown';
	}
	return usage.model ?? call.model ?? 'unknown';
}

/**
 * Returns an inspector for a node request that is a model call, else `undefined`. The inspector
 * reads the usage from the response and writes one record to `recorder`. A response without
 * usage writes nothing, and is counted.
 */
export function inspectModelCall(
	request: ModelUsageRequest,
	recorder: ModelCallRecorder,
): ModelUsageResponseInspector | undefined {
	const call = detectModelCall(request.url, request.requestBody);
	if (!call) return undefined;

	const startedAt = new Date();
	const readerOptions: UsageReaderOptions = {
		// The request lets a stream without usage get an estimate.
		requestBody: call.body,
		lineDelimitedJson: call.format === 'ollama',
	};
	let reader: UsageReader | undefined;

	const report = (usage: ParsedUsage | undefined) => {
		if (!usage) {
			recorder.countCallWithoutUsage(call.format);
			return;
		}
		const record = createModelUsageRecord(
			{
				provider: billedProvider(request, call, usage),
				model: billedModel(request, call, usage),
				providerResponseId: usage.providerResponseId,
				inputTokens: usage.inputTokens,
				outputTokens: usage.outputTokens,
				reasoningTokens: usage.reasoningTokens,
				cacheReadTokens: usage.cacheReadTokens,
				cacheWriteTokens: usage.cacheWriteTokens,
				cacheWriteLongTtlTokens: usage.cacheWriteLongTtlTokens,
				usageEstimated: usage.estimated,
				startedAt,
				finishedAt: new Date(),
				capturedBy: 'http',
				credential: credentialFromNode(request.credentials, request.credentialType),
			},
			request.context,
		);
		if (record) recorder.write(record);
	};

	return {
		onResponse: (body) => report(parseProviderUsage(body, readerOptions)),
		readsStream: (contentType) => {
			const mediaType = contentType.split(';')[0].trim().toLowerCase();
			return USAGE_STREAM_TYPES.includes(mediaType);
		},
		onStreamChunk: (chunk) => (reader ??= createUsageReader(readerOptions)).push(chunk),
		// A stream that stopped early still cost tokens, so it reports what it read. A stream that
		// closed before any chunk read nothing, so it says nothing about the usage of the provider.
		onStreamEnd: (complete) => {
			if (!reader && !complete) return;
			report(reader?.result());
		},
	};
}
