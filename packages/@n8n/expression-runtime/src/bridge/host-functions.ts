import type { NodeProxy } from '../types/evaluator';
import type { ErrorSentinel } from '../runtime/lazy-proxy';
import {
	isEscapedTransferValue,
	TRANSFER_ESCAPED_KEY,
	TRANSFER_VALUE_KEY,
	unboxPrimitive,
} from '../runtime/transfer';
import { bridgeMessageSchema } from './bridge-messages';
import { prepareForGuest } from './guest-transfer';
import type { HostDataResolver } from './host-data-resolver';

// ============================================================================
// Host-side functions shared by the expression bridges.
//
// Both IsolatedVmBridge and QuickJsBridge expose the same four host
// callbacks to the guest — getValueAtPath, getArrayElement, callHost,
// readBatch — plus the error-sentinel helpers and bundle loader around them.
// The logic is engine-agnostic: each bridge wraps these functions in its own
// callback mechanism (ivm.Callback / vm.newFunction) and marshals the
// plain, JSON-shaped return values across its own boundary.
// ============================================================================

/** Check if a value is an error sentinel returned by serializeError. */
export function isErrorSentinel(value: unknown): value is ErrorSentinel {
	return (
		typeof value === 'object' &&
		value !== null &&
		(value as Record<string, unknown>).__isError === true
	);
}

/**
 * Wrap host-call data whose root looks like an error sentinel or an escape
 * wrapper, so the guest reads it as data.
 */
export function escapeHostResult(value: unknown): unknown {
	return isErrorSentinel(value) || isEscapedTransferValue(value)
		? { [TRANSFER_ESCAPED_KEY]: true, [TRANSFER_VALUE_KEY]: value }
		: value;
}

/**
 * Serialize an error into a transferable metadata object.
 *
 * Host-side callbacks (getValueAtPath, etc.) catch errors and return this
 * sentinel instead of letting the error cross the boundary (which strips
 * custom class identity and properties). The guest-side proxy detects
 * __isError and throws the sentinel; the host reconstructs a real Error
 * after it round-trips back (see reconstructError).
 */
export function serializeError(err: unknown): ErrorSentinel {
	if (err instanceof Error) {
		const extra = Object.fromEntries(
			Object.entries(err).filter(([key]) => key !== 'name' && key !== 'message' && key !== 'stack'),
		);
		return {
			__isError: true,
			name: err.name,
			message: err.message,
			stack: err.stack,
			extra,
			fromHost: true,
		};
	}
	return { __isError: true, name: 'Error', message: String(err), extra: {}, fromHost: true };
}

/**
 * Reconstruct an error from a serialized error sentinel.
 *
 * Restores the name, stack, and custom properties that would otherwise be
 * lost crossing the guest boundary.
 */
export function reconstructError(data: ErrorSentinel): Error {
	const error = new Error(data.message);
	error.name = data.name || 'Error';
	if (data.stack) {
		error.stack = data.stack;
	}

	// Restore custom properties transferred across the boundary
	if (data.extra) {
		Object.assign(error, data.extra);
	}

	return error;
}

/**
 * Navigate the data object by path and return metadata or a primitive value.
 *
 * Used by createDeepLazyProxy when accessing properties. Returns metadata
 * markers for arrays and objects, or the primitive value directly.
 *
 * Special-case: paths starting with ['$item', index] call data.$item(index)
 * to get the sub-proxy for that item, then continue navigating the rest;
 * likewise ['$', nodeName] calls data.$(nodeName).
 *
 * Function-typed values are returned as `undefined` — every callable on
 * the host data surface (`$('Foo').first()`, `$items()`, `$fromAI()`,
 * `$evaluateExpression()`) is wired guest-side via
 * the typed-RPC dispatcher (`callHost`). No expression form should
 * reach a function through this path (invariant:
 * __tests__/host-fn-shadowing.test.ts).
 */
export function getValueAtPath(data: WorkflowData, pathArr: string[]): unknown {
	let value: unknown = data;
	let startIndex = 0;
	const itemFn = (data as Record<string, unknown>).$item;
	if (pathArr.length >= 2 && pathArr[0] === '$item' && typeof itemFn === 'function') {
		const itemIndex = parseInt(pathArr[1], 10);
		if (!isNaN(itemIndex)) {
			value = (itemFn as (i: number) => unknown)(itemIndex);
			startIndex = 2;
		}
	} else {
		const dollarFn = (data as Record<string, unknown>).$;
		if (pathArr.length >= 2 && pathArr[0] === '$' && typeof dollarFn === 'function') {
			value = (dollarFn as (name: string) => unknown)(pathArr[1]);
			startIndex = 2;
		}
	}
	for (let i = startIndex; i < pathArr.length; i++) {
		value = (value as Record<string, unknown>)?.[pathArr[i]];
		if (value === undefined || value === null) {
			return value;
		}
	}

	// Only non-negative integer indices select array items.
	if (!Number.isInteger(index) || index < 0) {
		return undefined;
	}

	return toHostMetadata(arr[index]);
}

/** Own string keys of a boxed primitive other than a String's indices and `length`. */
function ownFieldsOf(
	value: object,
	primitive: string | number | boolean | bigint,
): { keys: string[]; hiddenKeys: string[] } {
	const isString = typeof primitive === 'string';
	const indexCount = isString ? primitive.length : 0;
	const names = Object.getOwnPropertyNames(value);
	if (names.length <= (isString ? indexCount + 1 : 0)) {
		return { keys: [], hiddenKeys: [] };
	}
	const keys: string[] = [];
	const hiddenKeys: string[] = [];
	for (let i = indexCount; i < names.length; i++) {
		const key = names[i];
		if (isString && key === 'length') continue;
		if (Object.getOwnPropertyDescriptor(value, key)?.enumerable === true) {
			keys.push(key);
		} else {
			hiddenKeys.push(key);
		}
	}
	return { keys, hiddenKeys };
}

/**
 * Describe a boxed primitive without reading its own fields. Without own fields
 * it goes across as it is. With own fields it goes across with their key lists,
 * because a direct transfer copies only the primitive.
 */
function boxedPrimitiveToHostMetadata(
	value: object,
	primitive: string | number | boolean | bigint,
): unknown {
	const { keys, hiddenKeys } = ownFieldsOf(value, primitive);
	if (keys.length === 0 && hiddenKeys.length === 0) {
		return value;
	}
	return hiddenKeys.length === 0
		? { __isBoxed: true, __value: value, __keys: keys }
		: { __isBoxed: true, __value: value, __keys: keys, __hiddenKeys: hiddenKeys };
}

/** Describe objects and arrays without reading their contents. */
export function toHostMetadata(value: unknown): unknown {
	// Host functions use the callHost channel, not the lazy data path.
	if (typeof value === 'function') {
		return undefined;
	}

	if (value instanceof Error) {
		return prepareForGuest(value);
	}

	if (Array.isArray(value)) {
		return {
			__isArray: true,
			__length: value.length,
			__data: null,
		};
	}

	// Dates have no enumerable own keys. Transfer the value directly.
	if (value instanceof Date) {
		return value;
	}

	if (value !== null && typeof value === 'object') {
		const primitive = unboxPrimitive(value);
		return primitive === undefined
			? {
					__isObject: true,
					__keys: Object.keys(value),
				}
			: boxedPrimitiveToHostMetadata(value, primitive);
	}

	return value;
}

/**
 * Host-side dispatcher for the typed-RPC `callHost` channel.
 *
 * The guest sends one envelope per typed RPC invocation:
 *   `callHost({ type: 'getNodeFirst', nodeName, branchIndex?, runIndex? })`
 *
 * Inputs cross a trust boundary, so the dispatcher parses every envelope
 * with the host-side zod schema (`bridgeMessageSchema`) before any
 * dispatch happens. Anything that deviates from the declared shape —
 * unknown `type`, missing required fields, extra unexpected fields,
 * wrong field types — fails the parse and throws; the calling bridge
 * catches and returns an error sentinel to the guest.
 *
 * After parsing, `switch (msg.type)` dispatches with a fully narrowed
 * message type. The operation set is exactly the cases in this switch;
 * the `type` field selects a static branch in source, not a property
 * lookup on a runtime object. Each case reads a fixed literal property
 * name off the host-side data proxy — the guest cannot influence which
 * property is dereferenced.
 *
 * Return-value note: cases must return plain, structured-clone-able,
 * JSON-shaped data. Each bridge marshals the result across its own
 * boundary (structured clone for isolated-vm, sentinel-wrapped JSON
 * round-trip for QuickJS), so engine objects or other non-cloneable
 * values must not be returned. An Error in a result crosses as a marker
 * (see `prepareForGuest`).
 */
export function dispatchHostCall(rawMsg: unknown, resolver: HostDataResolver): unknown {
	return prepareForGuest(dispatchHostMessage(rawMsg, resolver));
}

/** Return the host node proxy of `$(nodeName)` from the resolver cache. */
function resolveNode(resolver: HostDataResolver, nodeName: string): NodeProxy | undefined {
	const node = resolver.resolve(['$', nodeName]);
	return typeof node === 'object' && node !== null ? node : undefined;
}

function dispatchHostMessage(rawMsg: unknown, resolver: HostDataResolver): unknown {
	const msg = bridgeMessageSchema.parse(rawMsg);
	const data = resolver.getData();
	switch (msg.type) {
		// The `$('Foo').{first,last,all}` typed RPCs.
		//
		// Eliminating `data.$` as a host-callable entirely would require
		// reaching the `WorkflowDataProxy` internals (e.g.
		// `getNodeExecutionOrPinnedData`) rather than the public `$()` API;
		// that's a follow-up.
		//
		// `data.$` is a host-wired function (`WorkflowDataProxy`'s `$`). If it
		// ever isn't, optional chaining short-circuits to `undefined` — the
		// same observable result the runtime's `E()` handler produces from any
		// thrown error here.
		case 'getNodeFirst':
			return resolveNode(resolver, msg.nodeName)?.first?.(msg.branchIndex, msg.runIndex);
		case 'getNodeLast':
			return resolveNode(resolver, msg.nodeName)?.last?.(msg.branchIndex, msg.runIndex);
		case 'getNodeAll':
			return resolveNode(resolver, msg.nodeName)?.all?.(msg.branchIndex, msg.runIndex);
		// The `$input.{first,last,all}` typed RPCs.
		//
		// Each reads a fixed literal property name off `data.$input` (the
		// host's `WorkflowDataProxy` input proxy). The host enforces zero
		// arguments on these methods — the schemas have no fields besides
		// `type`, so the guest cannot pass anything that would trigger the
		// "should have no arguments" error path on the host side.
		case 'getInputFirst':
			return data.$input?.first?.();
		case 'getInputLast':
			return data.$input?.last?.();
		case 'getInputAll':
			return data.$input?.all?.();
		// `$items(nodeName?, outputIndex?, runIndex?)` — the global accessor
		// for a node's execution data. Reads the literal `$items` property
		// off `data` (host-wired by `WorkflowDataProxy`) and forwards the
		// validated args verbatim. The host applies its own defaults when
		// fields are `undefined`.
		case 'getItems':
			return data.$items?.(msg.nodeName, msg.outputIndex, msg.runIndex);
		// `$fromAI(name, description?, type?, defaultValue?)` and its
		// `$fromAi` / `$fromai` aliases. Reads the literal `$fromAI` property
		// off `data` (host-wired) and forwards the args. The host validates
		// `name` (required + regex) and applies its own resolution / fallback
		// logic, so empty / invalid names surface as the host's structured
		// `ExpressionError` rather than a generic zod parse error.
		//
		// Note: `msg.valueType` maps to the host's third positional parameter
		// (`_type` in `WorkflowDataProxy.handleFromAi`). The bridge protocol
		// renames it to avoid collision with the `type` discriminator on the
		// envelope — the host parameter currently goes unused, but if it ever
		// gains a name (`type`), this mapping should stay explicit.
		case 'fromAi':
			return data.$fromAI?.(msg.name, msg.description, msg.valueType, msg.defaultValue);
		// The `$('Foo').pairedItem(itemIndex?)` / `.itemMatching(...)` /
		// `.item` cluster. Three separate typed RPCs, each reading exactly one
		// literal property off the host node proxy.
		//
		// The split is load-bearing: the host's `pairedItemMethod` closure
		// captures which property name the proxy `get` trap saw, and uses
		// that to pick the right error message (e.g. "Missing item index for
		// .itemMatching()") and to decide between method-call vs getter
		// semantics for `.item`. Reading the matching property here lets
		// those host-side branches fire exactly as they do in the legacy
		// engine; no in-guest validation needed.
		case 'getNodePairedItem':
			return resolveNode(resolver, msg.nodeName)?.pairedItem?.(msg.itemIndex);
		case 'getNodeItemMatching':
			return resolveNode(resolver, msg.nodeName)?.itemMatching?.(msg.itemIndex);
		case 'getNodeItem':
			// `.item` is a host getter — accessing it invokes the resolver and
			// returns the value immediately. Optional chaining only short-
			// circuits on null/undefined; the getter still fires on access.
			return resolveNode(resolver, msg.nodeName)?.item;
		// The host node proxy cannot cross the boundary, so only its errors are returned.
		case 'checkNode':
			resolveNode(resolver, msg.nodeName);
			return undefined;
		// `$evaluateExpression(expression, itemIndex?)`. Forwards the string
		// to the host's nested-evaluation helper, which re-enters the
		// expression engine on the inner expression. Under the VM engine this
		// round-trips through the bridge again on a fresh evaluation cycle,
		// which is the same shape the legacy engine supports.
		case 'evaluateExpression':
			return data.$evaluateExpression?.(msg.expression, msg.itemIndex);
		default: {
			// Unreachable at runtime — zod rejects unknown `type` values
			// before the switch. The `never` assignment is the compile-time
			// guard: a new schema added to `bridgeMessageSchema` without a
			// matching case here becomes a type error.
			const exhaustive: never = msg;
			void exhaustive;
			throw new Error('Unhandled bridge message');
		}
	}
}
