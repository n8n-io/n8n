// Compile build-tool SDK code into workflow JSON for a seed. Uses
// @n8n/workflow-sdk directly (resolves to built dist) rather than
// @n8n/ai-workflow-builder's handler, whose `@/`-aliased source doesn't resolve
// under the eval harness's tsx runtime. Seeding only needs the JSON.

import {
	getSchemaBaseDirs,
	parseWorkflowCodeToBuilder,
	setSchemaBaseDirs,
} from '@n8n/workflow-sdk';
import type { WorkflowJSON } from '@n8n/workflow-sdk';

import { resolveEvalNodeDefinitionDirs } from './stub-services';

/** Matches any import statement — SDK functions are globals when parsed. */
const IMPORT_REGEX = /^\s*import\s+(?:[\s\S]*?from\s+)?['"]([^'"]+)['"];?\s*$/gm;

function stripImportStatements(code: string): string {
	return code
		.replace(IMPORT_REGEX, '')
		.replace(/^\s*\n/, '')
		.trim();
}

/**
 * Seed code can omit a node version. The SDK then reads the latest version from
 * the built node definitions, so the SDK must know where they are. Without the
 * builds, the parse fails with an SDK error that names the node type.
 *
 * The dirs are set for the parse only. They also turn on schema validation in the
 * SDK, and a seed must not change how the rest of the eval process validates.
 */
function withNodeDefinitionDirs<T>(parse: () => T): T {
	const previous = getSchemaBaseDirs();
	const dirs = previous.length > 0 ? [] : resolveEvalNodeDefinitionDirs();
	if (dirs.length === 0) return parse();
	setSchemaBaseDirs(dirs);
	try {
		return parse();
	} finally {
		setSchemaBaseDirs(previous);
	}
}

export function parseSeedWorkflowCode(code: string): { workflow: WorkflowJSON } {
	return withNodeDefinitionDirs(() => {
		const builder = parseWorkflowCodeToBuilder(stripImportStatements(code));
		// Deterministic node ids across re-parses, matching how the builder persists.
		builder.regenerateNodeIds();
		return { workflow: builder.toJSON({ tidyUp: true }) };
	});
}
