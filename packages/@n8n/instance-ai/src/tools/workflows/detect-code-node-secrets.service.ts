/**
 * Utility-model secret audit for new or modified Code nodes before workflow save.
 * Never throws: model outages degrade gracefully without blocking the build.
 */

import type { AnthropicThinkingEffort, FetchFn } from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { z } from 'zod';

import { computeChangedNodeNames } from './workflow-node-diff';
import type { ValidationWarning } from './workflow-validation-warnings';
import type { Logger } from '../../logger';
import type { HelperUsageHook, ModelConfig } from '../../types';
import { generateValidatedJson } from '../../utils/generate-validated-json';

export const CODE_SECRETS_DETECTOR_EFFORT: AnthropicThinkingEffort = 'low';

const PYTHON_LANGUAGES = new Set(['python', 'pythonNative']);
const CODE_NODE_TYPES = new Set(['n8n-nodes-base.code', '@n8n/n8n-nodes-langchain.toolCode']);
const FUNCTION_NODE_TYPES = new Set(['n8n-nodes-base.function', 'n8n-nodes-base.functionItem']);
const MAX_CODE_CHARS_PER_NODE = 12_000;

export interface DetectCodeNodeSecretsInput {
	workflow: WorkflowJSON;
	savedWorkflow?: WorkflowJSON;
	model?: ModelConfig;
	utilityModel?: ModelConfig;
	modelFetch?: FetchFn;
	onHelperUsage?: HelperUsageHook;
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
	if (CODE_NODE_TYPES.has(node.type)) {
		const isPython =
			(node.type !== 'n8n-nodes-base.code' || (node.typeVersion ?? 1) >= 2) &&
			typeof params.language === 'string' &&
			PYTHON_LANGUAGES.has(params.language);
		parameterPath = isPython ? 'pythonCode' : 'jsCode';
	} else if (FUNCTION_NODE_TYPES.has(node.type)) {
		parameterPath = 'functionCode';
	}

	if (!parameterPath) return undefined;
	const code = params[parameterPath];
	return typeof code === 'string' && code.trim().length > 0 ? { parameterPath, code } : undefined;
}

const LlmResponseSchema = z.record(
	z.string(),
	z.object({
		hasSecret: z.boolean(),
		confidence: z.enum(['high', 'low']).optional(),
		identifiers: z.array(z.string()).optional(),
		reason: z.string().optional(),
	}),
);

const SYSTEM_INSTRUCTIONS = `You audit n8n Code nodes for hardcoded secrets.
Flag literal API keys, tokens, passwords, shared webhook secrets, HMAC signing keys, private keys, or secret placeholders written in code (assigned, passed inline, compared, or embedded in headers/URLs).
Do NOT flag runtime reads ($env, $vars, $json, $input, $('Node'), process.env) or non-secret strings (URLs without credentials, header names without values, log/error messages, regexes, schema keys, status values).
Set "confidence": "high" only when sure; use "low" when uncertain.
In "identifiers" and "reason", describe only the variable/location and issue — NEVER include or quote the secret value.
Return only a JSON object keyed by exact node name: {"hasSecret": boolean, "confidence": "high"|"low", "identifiers": string[], "reason": string}.`;

export async function detectCodeNodeSecrets(
	input: DetectCodeNodeSecretsInput,
): Promise<ValidationWarning[]> {
	const changedNames = input.savedWorkflow
		? new Set(computeChangedNodeNames(input.workflow, input.savedWorkflow))
		: undefined;

	const candidates: CodeCandidate[] = [];
	for (const node of input.workflow.nodes ?? []) {
		if (!node.name || node.disabled || (changedNames && !changedNames.has(node.name))) continue;
		const active = activeCode(node);
		if (active) candidates.push({ nodeName: node.name, nodeType: node.type, ...active });
	}
	if (candidates.length === 0) return [];

	const model = input.utilityModel ?? input.model;
	if (model === undefined) return [];

	const blocks = candidates.map((c) => {
		const code =
			c.code.length > MAX_CODE_CHARS_PER_NODE
				? `${c.code.slice(0, MAX_CODE_CHARS_PER_NODE)}\n/* ...truncated... */`
				: c.code;
		return `Node: ${c.nodeName} [${c.nodeType}] (${c.parameterPath})\n${code}`;
	});

	const result = await generateValidatedJson('code-node-secret-audit', {
		model,
		effort: CODE_SECRETS_DETECTOR_EFFORT,
		instructions: SYSTEM_INSTRUCTIONS,
		userText: `${blocks.join('\n\n---\n\n')}\n\nJSON keys: ${candidates.map((c) => `"${c.nodeName}"`).join(', ')}.`,
		schema: LlmResponseSchema,
		modelFetch: input.modelFetch,
		onHelperUsage: input.onHelperUsage,
	});

	if (!result.ok) {
		input.logger?.warn(
			`Code node secret audit failed (${result.message ?? result.reason}); skipping ${candidates.length} node(s)`,
		);
		return [];
	}

	const warnings: ValidationWarning[] = [];
	for (const c of candidates) {
		const finding = result.data[c.nodeName];
		if (!finding?.hasSecret || finding.confidence === 'low') continue;
		const ids = (finding.identifiers ?? []).map((id) => id.trim()).filter(Boolean);
		const detail = ids.length > 0 ? ` (${ids.map((id) => `"${id}"`).join(', ')})` : '';
		const reason = finding.reason?.trim() ? ` ${finding.reason.trim().replace(/\.?$/, '.')}` : '';
		warnings.push({
			code: 'HARDCODED_CREDENTIALS',
			nodeName: c.nodeName,
			parameterPath: c.parameterPath,
			severity: 'warning',
			message:
				`'${c.nodeName}' [${c.nodeType}] appears to hardcode a secret${detail} in ${c.parameterPath}.${reason} ` +
				'Never hardcode secrets in Code nodes. Use a credential-capable node instead — ' +
				'HTTP Request, Webhook auth, Crypto, or a native integration node — ' +
				'or tell the user if no native node supports this secret.',
		});
	}
	return warnings;
}
