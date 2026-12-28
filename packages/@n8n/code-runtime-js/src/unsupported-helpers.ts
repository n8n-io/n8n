import type { IWorkflowDataProxyData } from 'n8n-workflow';
import { type Context, runInContext } from 'node:vm';

const FROM_AI_ALIASES = ['$fromAI', '$fromAi', '$fromai'];

const CODE_TOOL_NODE_TYPE = '@n8n/n8n-nodes-langchain.toolCode';

function rejectHelper(name: string, nodeType?: string): never {
	throw new Error(
		nodeType === CODE_TOOL_NODE_TYPE
			? `"${name}" is not supported in the Code Tool. Use "query" to read the tool input`
			: `"${name}" is not supported in the Code node`,
	);
}

/**
 * Rejects the AI tool helpers of the data proxy. Expressions in node parameters
 * use their own data proxy, so the helpers still work there.
 */
export function rejectAiHelpers(
	dataProxy: IWorkflowDataProxyData,
	nodeType: string,
): IWorkflowDataProxyData {
	return new Proxy(dataProxy, {
		// A copy of the proxy reads all listed keys, so do not list the key that throws on read
		ownKeys: (target) => Reflect.ownKeys(target).filter((key) => key !== '$tool'),
		get(target, key, receiver) {
			if (key === '$tool') return rejectHelper(key, nodeType);
			if (typeof key === 'string' && FROM_AI_ALIASES.includes(key)) {
				return () => rejectHelper(key, nodeType);
			}

			const value: unknown = Reflect.get(target, key, receiver);
			// `$item(0)` returns a new data proxy. In the combined binary mode, `$item` is not a function.
			if (key === '$item' && typeof value === 'function') {
				return (...args: Parameters<IWorkflowDataProxyData['$item']>) =>
					rejectAiHelpers(target.$item(...args), nodeType);
			}
			return value;
		},
	});
}

/** Adds a `$tool` global that throws on read. */
export function rejectToolGlobal(context: Context, nodeType?: string): void {
	// `node:vm` ignores an error from a getter on the context itself, so put the getter
	// on the prototype of the global object. Each context has its own prototype.
	const globalPrototype: object = runInContext('Object.getPrototypeOf(globalThis)', context);
	Object.defineProperty(globalPrototype, '$tool', { get: () => rejectHelper('$tool', nodeType) });
}
