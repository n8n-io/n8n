import { resolve } from 'node:path';
import { build, normalizePath, type Plugin } from 'vite';

// Only bundle the SDK and our bridge. The author supplies the HTML at runtime.
export function inlineMcpAppBridge(): Plugin {
	const entry = normalizePath(resolve(import.meta.dirname, 'src/builder/bridge.ts'));

	return {
		name: 'inline-mcp-app-bridge',
		enforce: 'pre',
		async load(id) {
			if (id !== `${entry}?raw`) return;

			const result = await build({
				configFile: false,
				logLevel: 'silent',
				build: {
					write: false,
					lib: { entry, formats: ['iife'], name: 'McpAppBridge' },
				},
			});
			const bundle = Array.isArray(result) ? result[0] : result;
			const script = 'output' in bundle && bundle.output.length === 1 && bundle.output[0];
			if (!script || script.type !== 'chunk') {
				throw new Error('Expected a single MCP App bridge script');
			}
			return `export default ${JSON.stringify(script.code.replace(/<\/script/gi, '<\\/script'))};`;
		},
	};
}
