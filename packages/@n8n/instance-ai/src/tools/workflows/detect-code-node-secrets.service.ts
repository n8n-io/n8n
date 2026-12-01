/**
 * Utility-model secret audit for new or modified Code nodes before workflow save.
 * Model outages degrade without blocking the build; cancellation propagates.
 */

import { throwIfAborted, type AnthropicThinkingEffort, type FetchFn } from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';
import { z } from 'zod';

import { runsPython } from './detect-python-code-constraints';
import { computeChangedNodeNames } from './workflow-node-diff';
import type { ValidationWarning } from './workflow-validation-warnings';
import type { Logger } from '../../logger';
import type { HelperUsageHook, ModelConfig } from '../../types';
import { generateValidatedJson } from '../../utils/generate-validated-json';

const CODE_SECRETS_DETECTOR_EFFORT: AnthropicThinkingEffort = 'low';

const FUNCTION_NODE_TYPES = new Set(['n8n-nodes-base.function', 'n8n-nodes-base.functionItem']);
const MAX_CODE_CHARS_PER_CHUNK = 12_000;
const CHUNK_OVERLAP_CHARS = 200;
const MAX_REQUEST_CODE_CHARS = 24_000;

/** High-recall pre-filter: skip the LLM on pure data-transform Code nodes. */
const SECRET_CONTEXT_RE =
	/\b(?:secret|token|api[_-]?key|password|passwd|pwd|auth(?:orization)?|bearer|credential|private[_-]?key|signing|hmac|webhook|access[_-]?key|client[_-]?secret|jwt|cookie|headers?|fetch|axios|httprequest|requests\.|urllib|crypto|createhmac|createsign)\b/i;
const SECRET_SHAPE_RE =
	/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\b(?:sk|pk|whsec|ghp|gho|xox[bpas]|shpat|AKIA|AIza)[_-]?[A-Za-z0-9_-]{8,})|\beyJ[A-Za-z0-9_-]{10,}\./;
const OPAQUE_LITERAL_RE = /(['"`])[^\s'"`]{16,}\1/;

export interface DetectCodeNodeSecretsInput {
	workflow: WorkflowJSON;
	savedWorkflow?: WorkflowJSON;
	model?: ModelConfig;
	utilityModel?: ModelConfig;
	modelFetch?: FetchFn;
	onHelperUsage?: HelperUsageHook;
	abortSignal?: AbortSignal;
	logger?: Logger;
}

interface CodeCandidate {
	nodeName: string;
	nodeType: string;
	parameterPath: 'jsCode' | 'pythonCode' | 'functionCode';
	code: string;
}

interface AuditChunk {
	key: string;
	nodeName: string;
	nodeType: string;
	parameterPath: CodeCandidate['parameterPath'];
	chunkIndex: number;
	totalChunks: number;
	code: string;
}

function activeCode(
	node: WorkflowJSON['nodes'][number],
): { parameterPath: CodeCandidate['parameterPath']; code: string } | undefined {
	const params = node.parameters;
	if (!isRecord(params)) return undefined;

	let parameterPath: CodeCandidate['parameterPath'] | undefined;
	if (node.type === CODE_NODE_TYPE) {
		if ((node.typeVersion ?? 1) < 2) {
			parameterPath = 'jsCode';
		} else {
			parameterPath = runsPython(params) ? 'pythonCode' : 'jsCode';
		}
	} else if (node.type === CODE_TOOL_LANGCHAIN_NODE_TYPE) {
		parameterPath = runsPython(params) ? 'pythonCode' : 'jsCode';
	} else if (FUNCTION_NODE_TYPES.has(node.type)) {
		parameterPath = 'functionCode';
	}

	if (!parameterPath) return undefined;
	const code = params[parameterPath];
	return typeof code === 'string' && code.trim().length > 0 ? { parameterPath, code } : undefined;
}

function mightContainHardcodedSecret(code: string): boolean {
	return SECRET_CONTEXT_RE.test(code) || SECRET_SHAPE_RE.test(code) || OPAQUE_LITERAL_RE.test(code);
}

function splitCodeIntoChunks(candidate: CodeCandidate): AuditChunk[] {
	const { nodeName, nodeType, parameterPath, code } = candidate;
	if (code.length <= MAX_CODE_CHARS_PER_CHUNK) {
		return [
			{
				key: nodeName,
				nodeName,
				nodeType,
				parameterPath,
				chunkIndex: 0,
				totalChunks: 1,
				code,
			},
		];
	}

	const step = MAX_CODE_CHARS_PER_CHUNK - CHUNK_OVERLAP_CHARS;
	const slices: string[] = [];
	for (let start = 0; start < code.length; start += step) {
		slices.push(code.slice(start, start + MAX_CODE_CHARS_PER_CHUNK));
		if (start + MAX_CODE_CHARS_PER_CHUNK >= code.length) break;
	}

	return slices.map((slice, index) => ({
		key: `${nodeName}#chunk-${index + 1}`,
		nodeName,
		nodeType,
		parameterPath,
		chunkIndex: index,
		totalChunks: slices.length,
		code: slice,
	}));
}

function batchChunks(chunks: AuditChunk[]): AuditChunk[][] {
	const batches: AuditChunk[][] = [];
	let current: AuditChunk[] = [];
	let currentChars = 0;

	for (const chunk of chunks) {
		if (current.length > 0 && currentChars + chunk.code.length > MAX_REQUEST_CODE_CHARS) {
			batches.push(current);
			current = [];
			currentChars = 0;
		}
		current.push(chunk);
		currentChars += chunk.code.length;
	}
	if (current.length > 0) batches.push(current);
	return batches;
}

const LlmResponseSchema = z.record(
	z.string(),
	z.object({
		hasSecret: z.boolean(),
		confidence: z.enum(['high', 'low']).optional(),
	}),
);

const SYSTEM_INSTRUCTIONS = `You audit n8n Code nodes for hardcoded secrets.
Flag literal API keys, tokens, passwords, shared webhook secrets, HMAC signing keys, private keys, or secret placeholders written in code (assigned, passed inline, compared, or embedded in headers/URLs).
Do NOT flag runtime reads ($env, $vars, $json, $input, $('Node'), process.env) or non-secret strings (URLs without credentials, header names without values, log/error messages, regexes, schema keys, status values).
Set "confidence": "high" only when sure; use "low" when uncertain.
The user message is a JSON array of objects with "key", "nodeName", "nodeType", "parameterPath", "chunk", "totalChunks", and "code".
Return only a JSON object keyed by each item's exact "key": {"hasSecret": boolean, "confidence": "high"|"low"}.`;

export async function detectCodeNodeSecrets(
	input: DetectCodeNodeSecretsInput,
): Promise<ValidationWarning[]> {
	throwIfAborted(input.abortSignal);

	const model = input.utilityModel ?? input.model;
	if (model === undefined) return [];

	const eligible: CodeCandidate[] = [];
	for (const node of input.workflow.nodes ?? []) {
		if (!node.name || node.disabled) continue;
		const active = activeCode(node);
		if (active && mightContainHardcodedSecret(active.code)) {
			eligible.push({ nodeName: node.name, nodeType: node.type, ...active });
		}
	}
	if (eligible.length === 0) return [];

	const changedNames = input.savedWorkflow
		? new Set(computeChangedNodeNames(input.workflow, input.savedWorkflow))
		: undefined;
	const candidates = changedNames
		? eligible.filter((candidate) => changedNames.has(candidate.nodeName))
		: eligible;
	if (candidates.length === 0) return [];

	const batches = batchChunks(candidates.flatMap(splitCodeIntoChunks));
	const flaggedNodeNames = new Set<string>();

	const results = await Promise.all(
		batches.map(async (batch) => {
			const payload = batch.map((chunk) => ({
				key: chunk.key,
				nodeName: chunk.nodeName,
				nodeType: chunk.nodeType,
				parameterPath: chunk.parameterPath,
				chunk: chunk.chunkIndex + 1,
				totalChunks: chunk.totalChunks,
				code: chunk.code,
			}));
			const result = await generateValidatedJson('code-node-secret-audit', {
				model,
				effort: CODE_SECRETS_DETECTOR_EFFORT,
				instructions: SYSTEM_INSTRUCTIONS,
				userText: JSON.stringify(payload),
				schema: LlmResponseSchema,
				modelFetch: input.modelFetch,
				onHelperUsage: input.onHelperUsage,
				abortSignal: input.abortSignal,
			});
			return { batch, result };
		}),
	);

	throwIfAborted(input.abortSignal);

	for (const { batch, result } of results) {
		if (!result.ok) {
			input.logger?.warn(
				`Code node secret audit failed (${result.reason}); skipping ${batch.length} item(s)`,
			);
			continue;
		}
		for (const chunk of batch) {
			const finding = result.data[chunk.key];
			if (finding?.hasSecret && finding.confidence === 'high') {
				flaggedNodeNames.add(chunk.nodeName);
			}
		}
	}

	const warnings: ValidationWarning[] = [];
	for (const candidate of candidates) {
		if (!flaggedNodeNames.has(candidate.nodeName)) continue;
		warnings.push({
			code: 'HARDCODED_CREDENTIALS',
			nodeName: candidate.nodeName,
			parameterPath: candidate.parameterPath,
			severity: 'warning',
			message:
				`'${candidate.nodeName}' [${candidate.nodeType}] appears to hardcode a secret in ${candidate.parameterPath}. ` +
				'Never hardcode secrets in Code nodes. Use a credential-capable node instead — ' +
				'HTTP Request, Webhook auth, Crypto, or a native integration node — ' +
				'or tell the user if no native node supports this secret.',
		});
	}
	return warnings;
}
