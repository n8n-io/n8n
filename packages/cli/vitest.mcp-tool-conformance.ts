import path from 'node:path';
import { normalizePath, type Plugin } from 'vite';

const TOOL_FILE = /\/src\/modules\/mcp\/tools\/.+\.tool\.ts$/;
const FACTORY_EXPORT = /^export (const|function|async function) (create\w+Tool)\b/gm;

/**
 * Makes every MCP tool test also check the tool's output against its output schema.
 *
 * Strict MCP clients reject a tool result whose `structuredContent` does not match the
 * published output schema, also on error results. The SDK server check does not catch
 * this: it strips undeclared properties and skips error results. This plugin wraps
 * each `create*Tool` export in `src/modules/mcp/tools/**\/*.tool.ts` with
 * `withToolConformanceCheck`, so each handler result in a test is checked the way a
 * strict client checks it. New tools are covered without extra test code.
 *
 * Only tools in `*.tool.ts` files are checked. The agent and skill tools are defined in
 * `tools/agents` and `tools/skills` and have no output schema today. A tool with an
 * output schema belongs in a `*.tool.ts` file, so that this check covers it.
 *
 * The rewrite keeps every original line in place, so source positions do not move.
 */
export function mcpToolConformance(): Plugin {
	// Forward slashes: a Windows backslash would be an escape sequence in the import string.
	const helper = normalizePath(path.resolve(__dirname, 'test/shared/mcp-tool-conformance.ts'));

	return {
		name: 'n8n:mcp-tool-conformance',
		enforce: 'pre',
		transform(code, id) {
			const file = id.split('?')[0];
			if (!TOOL_FILE.test(file)) return null;

			const factories: string[] = [];
			const renamed = code.replace(FACTORY_EXPORT, (_match, kind: string, name: string) => {
				factories.push(name);
				return `${kind} __unchecked_${name}`;
			});
			if (factories.length === 0) {
				throw new Error(
					`${file} exports no create*Tool factory, so its output schema is not checked in tests. Export the tool through a create*Tool factory.`,
				);
			}

			const exports = factories
				.map((name) => `export const ${name} = withToolConformanceCheck(__unchecked_${name});`)
				.join('\n');
			return {
				code: `${renamed}\nimport { withToolConformanceCheck } from ${JSON.stringify(helper)};\n${exports}\n`,
				map: null,
			};
		},
	};
}
