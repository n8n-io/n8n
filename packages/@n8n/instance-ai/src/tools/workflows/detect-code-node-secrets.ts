import { SECRET_KEYS } from '@n8n/utils/scrub-secrets';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';

import { runsPython } from './detect-python-code-constraints';
import type { ValidationWarning } from './workflow-validation-warnings';

// The text scrubber also matches runtime reads. Only check quoted literal assignments here.
const ASSIGNMENT_TARGET =
	/(?:(?<![\w.-])(?<nameQuote>["']?)(?<name>[\w.-]+)\k<nameQuote>|\[\s*(?<keyQuote>["'])(?<key>[\w.-]+)\k<keyQuote>\s*\])\s*/;
const ASSIGNMENT_VALUE =
	/(?<operator>:|(?::\s*str\s*)?=)\s*(?<quote>["'`])(?<value>(?:(?:Bearer|Basic|Token) +)?(?:(?!\k<quote>)[^\s{}]){8,})\k<quote>/;
const ASSIGNMENT = new RegExp(ASSIGNMENT_TARGET.source + ASSIGNMENT_VALUE.source, 'gi');
const SECRET_NAME = new RegExp(`(?:^|[._-])(?:${SECRET_KEYS}|access[_-]?key|secret[_-]?key)$`, 'i');
const MASK = /^(?:(.)\1+|redacted|\[redacted\]|<redacted>|\*+(?:hidden|masked|redacted)\*+)$/i;

// Match strings first so that comment markers in URLs and other literals stay intact.
const STRING = /(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1/;
const JS_COMMENT = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//;
const PYTHON_COMMENT = /#[^\r\n]*/;

function fieldName(name: string): string {
	return name.replace(/[_-]/g, '').toLowerCase();
}

function hasInlineCredential(source: string, python: boolean): boolean {
	const comment = python ? PYTHON_COMMENT : JS_COMMENT;
	const tokens = new RegExp(`${STRING.source}|${comment.source}`, 'g');
	const code = source.replace(tokens, (token, quote: string | undefined) => (quote ? token : ' '));
	for (const match of code.matchAll(ASSIGNMENT)) {
		const { key, name = key, operator, value } = match.groups ?? {};
		if (!name || !value || MASK.test(value)) continue;
		const normalized = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
		if (!SECRET_NAME.test(normalized)) continue;
		// A colon after an expression can also introduce a ternary fallback.
		if (operator === ':') {
			const before = code.slice(0, match.index).trimEnd().at(-1);
			if (before !== '{' && before !== ',') continue;
		}
		const field = name.slice(name.lastIndexOf('.') + 1);
		if (fieldName(field) === fieldName(value)) continue;
		if (field === 'credentials' && value === 'same-origin') continue;
		return true;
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
		if (typeof code !== 'string' || !hasInlineCredential(code, parameterPath === 'pythonCode'))
			continue;
		warnings.push({
			code: 'HARDCODED_CREDENTIALS',
			nodeName: node.name,
			parameterPath,
			severity: 'informational',
			message: `Check ${parameterPath} in "${node.name}" for a possible inline credential. If it is a credential, move the authenticated step to HTTP Request, Webhook, or Crypto.`,
		});
	}
	return warnings;
}
