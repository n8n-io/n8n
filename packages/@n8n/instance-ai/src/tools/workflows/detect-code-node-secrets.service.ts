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

function activeCode(
	node: WorkflowJSON['nodes'][number],
): { parameterPath: CodeCandidate['parameterPath']; code: string } | undefined {
	const params = node.parameters;
	if (!isRecord(params)) return undefined;

	let parameterPath: CodeCandidate['parameterPath'] | undefined;
	if (node.type === CODE_NODE_TYPE) {
		parameterPath = (node.typeVersion ?? 1) >= 2 && runsPython(params) ? 'pythonCode' : 'jsCode';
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
The user message is a JSON array of objects with "nodeName", "nodeType", "parameterPath", and "code".
Return only a JSON object keyed by each item's exact "nodeName": {"hasSecret": boolean, "confidence": "high"|"low"}.`;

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

	const result = await generateValidatedJson('code-node-secret-audit', {
		model,
		effort: CODE_SECRETS_DETECTOR_EFFORT,
		instructions: SYSTEM_INSTRUCTIONS,
		userText: JSON.stringify(candidates),
		schema: LlmResponseSchema,
		modelFetch: input.modelFetch,
		onHelperUsage: input.onHelperUsage,
		abortSignal: input.abortSignal,
	});
	throwIfAborted(input.abortSignal);

	if (!result.ok) {
		input.logger?.warn(
			`Code node secret audit failed (${result.reason}); skipping ${candidates.length} node(s)`,
		);
		return [];
	}

	const warnings: ValidationWarning[] = [];
	for (const c of candidates) {
		const finding = result.data[c.nodeName];
		if (!finding?.hasSecret || finding.confidence !== 'high') continue;
		warnings.push({
			code: 'HARDCODED_CREDENTIALS',
			nodeName: c.nodeName,
			parameterPath: c.parameterPath,
			severity: 'warning',
			message:
				`'${c.nodeName}' [${c.nodeType}] appears to hardcode a secret in ${c.parameterPath}. ` +
				'Never hardcode secrets in Code nodes. Use a credential-capable node instead — ' +
				'HTTP Request, Webhook auth, Crypto, or a native integration node — ' +
				'or tell the user if no native node supports this secret.',
		});
	}
	return warnings;
}
