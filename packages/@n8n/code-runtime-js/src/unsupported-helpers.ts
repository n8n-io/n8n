import type { IWorkflowDataProxyData } from 'n8n-workflow';
import { type Context, runInContext } from 'node:vm';

const FROM_AI_ALIASES = ['$fromAI', '$fromAi', '$fromai'];

function rejectHelper(name: string): never {
	throw new Error(`"${name}" is not supported in the Code node`);
}

/**
 * Rejects the AI tool helpers of the data proxy. Expressions in node parameters
 * use their own data proxy, so the helpers still work there.
 */
export function rejectAiHelpers(dataProxy: IWorkflowDataProxyData): IWorkflowDataProxyData {
	return new Proxy(dataProxy, {
		// A copy of the proxy reads all listed keys, so do not list the key that throws on read
		ownKeys: (target) => Reflect.ownKeys(target).filter((key) => key !== '$tool'),
		get(target, key, receiver) {
			if (key === '$tool') return rejectHelper(key);
			if (typeof key === 'string' && FROM_AI_ALIASES.includes(key)) return () => rejectHelper(key);

			const value: unknown = Reflect.get(target, key, receiver);
			// `$item(0)` returns a new data proxy. In the combined binary mode, `$item` is not a function.
			if (key === '$item' && typeof value === 'function') {
				return (...args: Parameters<IWorkflowDataProxyData['$item']>) =>
					rejectAiHelpers(target.$item(...args));
			}
			return value;
		},
	});
}

/** Adds a `$tool` global that throws on read. */
export function rejectToolGlobal(context: Context): void {
	// `node:vm` ignores an error from a getter on the context itself, so put the getter
	// on the prototype of the global object. Each context has its own prototype.
	const globalPrototype: object = runInContext('Object.getPrototypeOf(globalThis)', context);
	Object.defineProperty(globalPrototype, '$tool', { get: () => rejectHelper('$tool') });
}
