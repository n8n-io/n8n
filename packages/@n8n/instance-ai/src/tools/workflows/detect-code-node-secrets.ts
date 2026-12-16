import { SECRET_KEYS } from '@n8n/utils/scrub-secrets';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';

import { runsPython } from './detect-python-code-constraints';
import type { ValidationWarning } from './workflow-validation-warnings';

// The text scrubber also matches runtime reads. Only check quoted literal assignments here.
const ASSIGNMENT =
	/(?<![\w.-])(?<nameQuote>["']?)(?<name>[\w.-]+)\k<nameQuote>\s*[:=]\s*(?<quote>["'`])(?<value>(?:(?:Bearer|Basic|Token) +)?(?:(?!\k<quote>)[^\s{}]){8,})\k<quote>/gi;
const SECRET_NAME = new RegExp(`(?:^|[._-])(?:${SECRET_KEYS}|access[_-]?key|secret[_-]?key)$`, 'i');

function hasInlineCredential(code: string): boolean {
	for (const match of code.matchAll(ASSIGNMENT)) {
		const { name, value } = match.groups ?? {};
		if (!name || !value || /^(.)\1+$/.test(value)) continue;
		const normalized = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
		if (SECRET_NAME.test(normalized)) return true;
	}
	return false;
}

function activeCodeField(node: WorkflowJSON['nodes'][number]) {
	switch (node.type) {
		case CODE_NODE_TYPE:
			if ((node.typeVersion ?? 1) < 2) return 'jsCode';
			return runsPython(node.parameters ?? {}) ? 'pythonCode' : 'jsCode';
		case CODE_TOOL_LANGCHAIN_NODE_TYPE:
			return runsPython(node.parameters ?? {}) ? 'pythonCode' : 'jsCode';
		case 'n8n-nodes-base.function':
		case 'n8n-nodes-base.functionItem':
			return 'functionCode';
		default:
			return undefined;
	}
}

export function detectCodeNodeSecrets(
	workflow: WorkflowJSON,
	changedNames?: string[],
): ValidationWarning[] {
	const changed = changedNames && new Set(changedNames);
	const warnings: ValidationWarning[] = [];
	for (const node of workflow.nodes ?? []) {
		if (!node.name || node.disabled || (changed && !changed.has(node.name))) continue;
		const parameterPath = activeCodeField(node);
		if (!parameterPath) continue;
		const code = node.parameters?.[parameterPath];
		if (typeof code !== 'string' || !hasInlineCredential(code)) continue;
		warnings.push({
			code: 'HARDCODED_CREDENTIALS',
			nodeName: node.name,
			parameterPath,
			severity: 'warning',
			message: `Remove the inline credential from ${parameterPath}. Use a node that supports credentials, such as HTTP Request, Webhook, or Crypto.`,
		});
	}
	return warnings;
}
