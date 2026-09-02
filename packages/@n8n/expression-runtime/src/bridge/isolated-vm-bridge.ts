import type ivm from 'isolated-vm';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { RuntimeBridge, BridgeConfig, ExecuteOptions, WorkflowData } from '../types';
import { DEFAULT_BRIDGE_CONFIG, TimeoutError, MemoryLimitError } from '../types';
import { readToAsciiCharmapJson } from '../extensions/to-ascii';
import { TO_ASCII_CHARMAP_HOST_FUNCTION } from '../runtime/host-function-names';
import type { BatchRequest, ErrorSentinel } from '../runtime/lazy-proxy';
import { unwrapTransferredValue } from '../runtime/transfer-codec';
import { BATCH_READ_LIMITS, batchReadBudget, readBatchAtPath } from './batch-read';
import type { BatchReadBudget } from './batch-read';
import { HostDataResolver } from './host-data-resolver';
import {
	dispatchHostCall,
	escapeHostResult,
	getArrayElement,
	getValueAtPath,
	isErrorSentinel,
	reconstructError,
	serializeError,
} from './host-functions';

// Lazy-loaded isolated-vm — avoids loading the native binary when the barrel
// file is statically imported (e.g. for error classes). The native module is
// only loaded when IsolatedVmBridge is actually constructed.
type IsolatedVm = typeof import('isolated-vm');
let _ivm: IsolatedVm | null = null;
/** Runtime bundle source, read once per process by loadRuntimeBundle(). */
let _runtimeBundle: string | null = null;

function getIvm(): IsolatedVm {
	if (!_ivm) {
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		_ivm = require('isolated-vm') as IsolatedVm;
	}
	return _ivm;
}

const BUNDLE_RELATIVE_PATH = path.join('dist', 'bundle', 'runtime.iife.js');

// Captured at module load so values rendered into generated code stay stable
// even if the global is later replaced.
const safeStringify = JSON.stringify;

// V8 compile cache for the runtime bundle (BridgeConfig.compileCache): the
// first bundle compile produces it, later builds consume it and skip
// re-parsing. V8 validates the data and recompiles when it is stale.
let _bundleCachedData: ivm.ExternalCopy<ArrayBuffer> | null = null;

// The runtime sets Script.cachedData when produceCachedData is passed, but
// ivm's typings omit the property (CachedDataResult exists unattached).
function producedCachedData(script: ivm.Script): ivm.ExternalCopy<ArrayBuffer> | null {
	const data: unknown = Reflect.get(script, 'cachedData');
	return data instanceof getIvm().ExternalCopy ? data : null;
}

/** Globals the runtime bundle must define. Verified after every bundle load. */
const RUNTIME_GLOBALS = [
	'DateTime',
	'extend',
	'createDeepLazyProxy',
	'SafeObject',
	'SafeError',
	'buildContext',
];

/** Evaluates inside the isolate to a JSON array of the RUNTIME_GLOBALS that are missing. */
const MISSING_RUNTIME_GLOBALS_SOURCE = `JSON.stringify(${JSON.stringify(RUNTIME_GLOBALS)}.filter((name) => typeof globalThis[name] === 'undefined'))`;

function assertRuntimeGlobals(missingJson: unknown): void {
	const missing: unknown = typeof missingJson === 'string' ? JSON.parse(missingJson) : missingJson;
	if (Array.isArray(missing) && missing.length > 0) {
		throw new Error(`Runtime bundle verification failed: missing ${missing.join(', ')}`);
	}
}

/**
 * The E() error handler injected into every isolate; see injectErrorHandler()
 * for the two exception-handling layers it participates in.
 */
const ERROR_HANDLER_SOURCE = `
	if (typeof E === 'undefined') {
		globalThis.E = function(error, _context) {
			// Re-throw ExpressionError / ExpressionExtensionError to match
			// the legacy handler in expression.ts. Errors from host callbacks
			// arrive as sentinels (not class instances), so check by name.
			const name = error?.name;
			if (name === 'ExpressionError' || name === 'ExpressionExtensionError') {
				throw error;
			}
			// Swallow everything else (TypeErrors, generic Errors, etc.)
			return undefined;
		};
	}
`;

/**
 * Read the runtime IIFE bundle by walking up from `__dirname` until
 * `dist/bundle/runtime.iife.js` is found.
 *
 * This works regardless of where the compiled output lives:
 *   - `src/bridge/`               (vitest running against source)
 *   - `dist/cjs/bridge/`          (CJS build)
 */
function loadRuntimeBundle(): string {
	if (_runtimeBundle !== null) return _runtimeBundle;
	let dir = __dirname;
	while (dir !== path.dirname(dir)) {
		try {
			_runtimeBundle = readFileSync(path.join(dir, BUNDLE_RELATIVE_PATH), 'utf-8');
			return _runtimeBundle;
		} catch {}
		dir = path.dirname(dir);
	}
	throw new Error(
		`Could not find runtime bundle (${BUNDLE_RELATIVE_PATH}) in any parent of ${__dirname}`,
	);
}

/**
 * IsolatedVmBridge - Runtime bridge using isolated-vm for secure expression evaluation.
 *
 * This bridge creates a V8 isolate with:
 * - Hard memory limit (128MB default)
 * - No access to Node.js APIs
 * - Timeout enforcement
 * - Complete isolation from host process
 *
 * Context reuse pattern: Create isolate/context once, reset state between evaluations.
 */
export class IsolatedVmBridge implements RuntimeBridge {
	private isolate: ivm.Isolate;
	private context?: ivm.Context;
	private initialized = false;
	private disposed = false;
	private config: Required<BridgeConfig>;
	private logger: Required<BridgeConfig>['logger'];

	constructor(config: BridgeConfig = {}) {
		this.config = {
			...DEFAULT_BRIDGE_CONFIG,
			...config,
		};
		this.logger = this.config.logger;

		// Create isolate with memory limit
		// Note: memoryLimit is in MB
		this.isolate = new (getIvm().Isolate)({ memoryLimit: this.config.memoryLimit });
	}

	/**
	 * Initialize the isolate and create execution context.
	 *
	 * Steps:
	 * 1. Create context
	 * 2. Set up basic globals (global reference)
	 * 3. Load runtime bundle (DateTime, extend, proxy system)
	 * 4. Verify proxy system
	 *
	 * Must be called before execute().
	 */
	async initialize(): Promise<void> {
		if (this.initialized) {
			return;
		}

		// Create context in the isolate
		this.context = await this.isolate.createContext();

		// Set up basic globals
		// jail is a reference to the context's global object
		const jail = this.context.global;

		// Set 'global' to reference itself (pattern from POC)
		// This allows code in isolate to access 'global.something'
		await jail.set('global', jail.derefInto());

		// The runtime bundle takes this function off the global object when it loads.
		await jail.set(TO_ASCII_CHARMAP_HOST_FUNCTION, new (getIvm().Callback)(readToAsciiCharmapJson));

		// Load runtime bundle (DateTime, extend, SafeObject, proxy system)
		await this.loadVendorLibraries();

		// Inject E() error handler needed by tournament-generated try-catch code
		await this.injectErrorHandler();

		this.initialized = true;

		this.logger.debug('[IsolatedVmBridge] Initialized successfully');
	}

	/**
	 * Load runtime bundle into the isolate.
	 *
	 * The runtime bundle includes:
	 * - DateTime, extend, extendOptional (expression engine globals)
	 * - SafeObject and SafeError wrappers
	 * - createDeepLazyProxy function
	 * - buildContext function
	 *
	 * @private
	 * @throws {Error} If context not initialized or bundle loading fails
	 */
	private async loadVendorLibraries(): Promise<void> {
		if (!this.context) {
			throw new Error('Context not initialized');
		}

		try {
			// Load runtime bundle (includes vendor libraries + proxy system)
			const runtimeBundle = loadRuntimeBundle();

			// Evaluate bundle in isolate context
			// This makes all exported globals available (DateTime, extend, extendOptional, SafeObject, SafeError, createDeepLazyProxy, buildContext)
			if (this.config.compileCache) {
				const script = await this.isolate.compileScript(
					runtimeBundle,
					_bundleCachedData ? { cachedData: _bundleCachedData } : { produceCachedData: true },
				);
				if (!_bundleCachedData) _bundleCachedData = producedCachedData(script);
				await script.run(this.context);
			} else {
				await this.context.eval(runtimeBundle);
			}

			assertRuntimeGlobals(await this.context.eval(MISSING_RUNTIME_GLOBALS_SOURCE));
			this.logger.debug('[IsolatedVmBridge] Runtime bundle loaded and verified');
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			throw new Error(`Failed to load runtime bundle: ${errorMessage}`);
		}
	}

	/**
	 * Inject the E() error handler into the isolate context.
	 *
	 * There are two exception-handling layers inside the isolate:
	 *
	 * 1. **Inner layer (this handler, `E()`)** — Tournament wraps each
	 *    expression with try-catch that calls `E(error, this)`. This handler
	 *    must match the legacy engine's behavior (set in expression.ts via
	 *    setErrorHandler):
	 *    - Re-throw ExpressionError / ExpressionExtensionError
	 *    - Swallow everything else (TypeErrors, generic Errors, etc.)
	 *
	 * 2. **Outer layer (`wrappedCode` try-catch in `execute()`)** — Catches
	 *    anything that escaped `E()` (e.g. re-thrown ExpressionErrors) and
	 *    serializes it into a sentinel object so the host can reconstruct it.
	 *
	 * Inside the isolate, errors from host callbacks arrive as sentinel
	 * objects ({ __isError, name, message, ... }) rather than class instances,
	 * so we match by name instead of instanceof.
	 *
	 * @private
	 * @throws {Error} If context not initialized
	 */
	private async injectErrorHandler(): Promise<void> {
		if (!this.context) {
			throw new Error('Context not initialized');
		}

		await this.context.eval(ERROR_HANDLER_SOURCE);

		this.logger.debug('[IsolatedVmBridge] Error handler injected successfully');
	}

	/**
	 * Synchronous variant of initialize(): the same steps through isolated-vm's
	 * sync APIs, for on-demand creation inside the synchronous evaluate() path
	 * (lazy acquisition with an exhausted pool). Blocks the event loop for the
	 * duration of one isolate setup — pool warmup should stay on the async
	 * initialize().
	 */
	initializeSync(): void {
		if (this.initialized) return;

		try {
			this.context = this.isolate.createContextSync();
			const jail = this.context.global;
			jail.setSync('global', jail.derefInto());
			jail.setSync(TO_ASCII_CHARMAP_HOST_FUNCTION, new (getIvm().Callback)(readToAsciiCharmapJson));

			if (this.config.compileCache) {
				const script = this.isolate.compileScriptSync(
					loadRuntimeBundle(),
					_bundleCachedData ? { cachedData: _bundleCachedData } : { produceCachedData: true },
				);
				if (!_bundleCachedData) _bundleCachedData = producedCachedData(script);
				script.runSync(this.context);
			} else {
				this.context.evalSync(loadRuntimeBundle());
			}

			assertRuntimeGlobals(this.context.evalSync(MISSING_RUNTIME_GLOBALS_SOURCE));

			this.context.evalSync(ERROR_HANDLER_SOURCE);
		} catch (error) {
			// A failed cold start must not retain the native isolate. dispose()
			// has no awaits before the isolate is released, so not awaiting it
			// here is safe.
			void this.dispose();
			throw error;
		}

		this.initialized = true;
		this.logger.debug('[IsolatedVmBridge] Initialized synchronously');
	}

	/**
	 * Create an ivm.Callback for getting value/metadata at a path.
	 *
	 * Used by createDeepLazyProxy when accessing properties. Returns metadata
	 * markers for arrays and objects, or the primitive value directly.
	 *
	 * Function-typed values are returned as `undefined` — every callable on
	 * the host data surface (`$('Foo').first()`, `$items()`, `$fromAI()`,
	 * `$evaluateExpression()`) is wired in-isolate via
	 * the typed-RPC dispatcher (`callHost`). No expression form should
	 * reach a function through this path.
	 *
	 * @private
	 */
	private createGetValueAtPathRef(resolver: HostDataResolver): ivm.Callback {
		return new (getIvm().Callback)((pathArr: string[]) => {
			try {
				return getValueAtPath(resolver, pathArr);
			} catch (err) {
				return serializeError(err);
			}
		});
	}

	/**
	 * Create an ivm.Callback for getting array elements at an index.
	 *
	 * Thin wrapper around the shared getArrayElement (see host-functions.ts
	 * for navigation and guard semantics); errors are caught and returned
	 * as sentinels instead of crossing the isolate boundary.
	 *
	 * @private
	 */
	private createGetArrayElementRef(resolver: HostDataResolver): ivm.Callback {
		return new (getIvm().Callback)((pathArr: string[], index: number) => {
			try {
				return getArrayElement(resolver, pathArr, index);
			} catch (err) {
				return serializeError(err);
			}
		});
	}

	/**
	 * Create an ivm.Callback that reads a batch of item data values in one call.
	 *
	 * Thin wrapper around the shared readBatchAtPath (see batch-read.ts);
	 * errors are caught and returned as sentinels instead of crossing the
	 * isolate boundary.
	 *
	 * @private
	 */
	private createReadBatchRef(resolver: HostDataResolver, budget: BatchReadBudget): ivm.Callback {
		return new (getIvm().Callback)(
			(pathArr: string[], start: number, step: number, request: BatchRequest) => {
				try {
					return readBatchAtPath(
						resolver,
						pathArr,
						start,
						step,
						request,
						BATCH_READ_LIMITS,
						budget,
					);
				} catch (err) {
					return serializeError(err);
				}
			},
		);
	}

	/**
	 * Create the ivm.Callback for the typed-RPC `callHost` channel.
	 *
	 * Thin wrapper around the shared dispatchHostCall (see host-functions.ts
	 * for envelope validation and per-message rationale); errors — including
	 * zod parse failures — are caught and returned as sentinels instead of
	 * crossing the isolate boundary.
	 *
	 * Return-value note: the dispatcher returns plain, structured-clone-able
	 * data. Results cross into the isolate through an ivm.Callback, which
	 * copies them via the structured-clone algorithm — JSON-shaped values,
	 * not isolated-vm objects (`Reference`/`ExternalCopy`) or other
	 * non-cloneable values.
	 *
	 * @private
	 */
	private createCallHostRef(resolver: HostDataResolver): ivm.Callback {
		return new (getIvm().Callback)((rawMsg: unknown) => {
			try {
				const msg = bridgeMessageSchema.parse(rawMsg);
				switch (msg.type) {
					case 'getNodeFirst':
						return this.handleGetNodeFirst(msg, data);
					case 'getNodeLast':
						return this.handleGetNodeLast(msg, data);
					case 'getNodeAll':
						return this.handleGetNodeAll(msg, data);
					case 'getInputFirst':
						return this.handleGetInputFirst(data);
					case 'getInputLast':
						return this.handleGetInputLast(data);
					case 'getInputAll':
						return this.handleGetInputAll(data);
					case 'getItems':
						return this.handleGetItems(msg, data);
					case 'fromAi':
						return this.handleFromAi(msg, data);
					case 'getNodePairedItem':
						return this.handleGetNodePairedItem(msg, data);
					case 'getNodeItemMatching':
						return this.handleGetNodeItemMatching(msg, data);
					case 'getNodeItem':
						return this.handleGetNodeItem(msg, data);
					case 'evaluateExpression':
						return this.handleEvaluateExpression(msg, data);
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
			} catch (err) {
				return serializeError(err);
			}
		});
	}

	/**
	 * Handlers for the `$('Foo').{first,last,all}` typed RPCs.
	 *
	 * Each handler reads a fixed literal property name off the host-side node
	 * proxy — the isolate cannot influence which property is dereferenced.
	 * Eliminating `data.$` as a host-callable entirely would require reaching
	 * the `WorkflowDataProxy` internals (e.g. `getNodeExecutionOrPinnedData`)
	 * rather than the public `$()` API; that's a follow-up.
	 *
	 * `data.$` is a host-wired function (`WorkflowDataProxy`'s `$`). If it
	 * ever isn't, optional chaining short-circuits to `undefined` — the same
	 * observable result the runtime's `E()` handler produces from any thrown
	 * error here.
	 *
	 * @private
	 */
	private handleGetNodeFirst(
		msg: Extract<BridgeMessage, { type: 'getNodeFirst' }>,
		data: WorkflowData,
	): unknown {
		return data.$?.(msg.nodeName)?.first?.(msg.branchIndex, msg.runIndex);
	}

	private handleGetNodeLast(
		msg: Extract<BridgeMessage, { type: 'getNodeLast' }>,
		data: WorkflowData,
	): unknown {
		return data.$?.(msg.nodeName)?.last?.(msg.branchIndex, msg.runIndex);
	}

	private handleGetNodeAll(
		msg: Extract<BridgeMessage, { type: 'getNodeAll' }>,
		data: WorkflowData,
	): unknown {
		return data.$?.(msg.nodeName)?.all?.(msg.branchIndex, msg.runIndex);
	}

	/**
	 * Handlers for the `$input.{first,last,all}` typed RPCs.
	 *
	 * Each reads a fixed literal property name off `data.$input` (the host's
	 * `WorkflowDataProxy` input proxy). The host enforces zero arguments on
	 * these methods — the schemas have no fields besides `type`, so the
	 * isolate cannot pass anything that would trigger the "should have no
	 * arguments" error path on the host side.
	 *
	 * @private
	 */
	private handleGetInputFirst(data: WorkflowData): unknown {
		return data.$input?.first?.();
	}

	private handleGetInputLast(data: WorkflowData): unknown {
		return data.$input?.last?.();
	}

	private handleGetInputAll(data: WorkflowData): unknown {
		return data.$input?.all?.();
	}

	/**
	 * Handler for `$items(nodeName?, outputIndex?, runIndex?)` — the
	 * global accessor for a node's execution data. Reads the literal
	 * `$items` property off `data` (host-wired by `WorkflowDataProxy`)
	 * and forwards the validated args verbatim. The host applies its own
	 * defaults when fields are `undefined`.
	 *
	 * @private
	 */
	private handleGetItems(
		msg: Extract<BridgeMessage, { type: 'getItems' }>,
		data: WorkflowData,
	): unknown {
		return data.$items?.(msg.nodeName, msg.outputIndex, msg.runIndex);
	}

	/**
	 * Handler for `$fromAI(name, description?, type?, defaultValue?)` and its
	 * `$fromAi` / `$fromai` aliases. Reads the literal `$fromAI` property
	 * off `data` (host-wired) and forwards the args. The host validates
	 * `name` (required + regex) and applies its own resolution / fallback
	 * logic, so empty / invalid names surface as the host's structured
	 * `ExpressionError` rather than a generic zod parse error.
	 *
	 * Note: `msg.valueType` maps to the host's third positional parameter
	 * (`_type` in `WorkflowDataProxy.handleFromAi`). The bridge protocol
	 * renames it to avoid collision with the `type` discriminator on the
	 * envelope — the host parameter currently goes unused, but if it ever
	 * gains a name (`type`), this mapping should stay explicit.
	 *
	 * @private
	 */
	private handleFromAi(
		msg: Extract<BridgeMessage, { type: 'fromAi' }>,
		data: WorkflowData,
	): unknown {
		return data.$fromAI?.(msg.name, msg.description, msg.valueType, msg.defaultValue);
	}

	/**
	 * Handlers for the `$('Foo').pairedItem(itemIndex?)` / `.itemMatching(...)` /
	 * `.item` cluster. Three separate typed RPCs, each reading exactly one
	 * literal property off the host node proxy.
	 *
	 * The split is load-bearing: the host's `pairedItemMethod` closure
	 * captures which property name the proxy `get` trap saw, and uses
	 * that to pick the right error message (e.g. "Missing item index for
	 * .itemMatching()") and to decide between method-call vs getter
	 * semantics for `.item`. Reading the matching property here lets
	 * those host-side branches fire exactly as they do in the legacy
	 * engine; no in-isolate validation needed.
	 *
	 * @private
	 */
	private handleGetNodePairedItem(
		msg: Extract<BridgeMessage, { type: 'getNodePairedItem' }>,
		data: WorkflowData,
	): unknown {
		return data.$?.(msg.nodeName)?.pairedItem?.(msg.itemIndex);
	}

	private handleGetNodeItemMatching(
		msg: Extract<BridgeMessage, { type: 'getNodeItemMatching' }>,
		data: WorkflowData,
	): unknown {
		return data.$?.(msg.nodeName)?.itemMatching?.(msg.itemIndex);
	}

	private handleGetNodeItem(
		msg: Extract<BridgeMessage, { type: 'getNodeItem' }>,
		data: WorkflowData,
	): unknown {
		// `.item` is a host getter — accessing it invokes the resolver and
		// returns the value immediately. Optional chaining only short-
		// circuits on null/undefined; the getter still fires on access.
		return data.$?.(msg.nodeName)?.item;
	}

	/**
	 * Handler for `$evaluateExpression(expression, itemIndex?)`. Forwards
	 * the string to the host's nested-evaluation helper, which re-enters
	 * the expression engine on the inner expression. Under the VM engine
	 * this round-trips through the bridge again as a new evaluation on the
	 * enclosing call's time budget, which is the same shape the legacy
	 * engine supports.
	 *
	 * @private
	 */
	private handleEvaluateExpression(
		msg: Extract<BridgeMessage, { type: 'evaluateExpression' }>,
		data: WorkflowData,
	): unknown {
		return data.$evaluateExpression?.(msg.expression, msg.itemIndex);
	}

	/**
	 * Execute JavaScript code in the isolated context.
	 *
	 * Flow:
	 * 1. Create four ivm.Callback instances scoped to the current data:
	 *    `getValueAtPath`, `getArrayElement`, `callHost`, `readBatch`.
	 * 2. Use evalClosureSync to run the code in a closure where `$0` to `$3`
	 *    are the callback references — no global mutable state.
	 * 3. buildContext() inside the isolate creates a fresh evaluation context
	 *    from the closure-scoped references.
	 *
	 * Each call gets its own closure, so nested and concurrent evaluations
	 * cannot see each other's data. Time is the exception: a nested call runs
	 * on what is left of the enclosing call's budget (see `elapsedMs`).
	 *
	 * @param code - JavaScript expression to evaluate
	 * @param data - Workflow data (e.g., { $json: {...}, $runIndex: 0 })
	 * @returns Result of the expression
	 * @throws {Error} If bridge not initialized or execution fails
	 */
	execute(code: string, data: WorkflowData, options?: ExecuteOptions): unknown {
		if (!this.initialized || !this.context) {
			throw new Error('Bridge not initialized. Call initialize() first.');
		}

		// A nested call runs on what is left of the configured timeout, so the
		// chain shares one budget: subtracting elapsed makes every frame's
		// deadline the same instant. A configured timeout of 0 means "no limit",
		// so there is nothing to share. A positive elapsed is the only nested
		// case that needs handling — a frame that has spent nothing is owed the
		// full timeout anyway.
		const elapsedMs = options?.elapsedMs ?? 0;
		const nested = elapsedMs > 0 && this.config.timeout > 0;
		let timeout = this.config.timeout;
		if (nested) {
			// isolated-vm rejects a fractional timeout and reads 0 or less as "no
			// timeout at all", so truncate, and fail here rather than pass on a
			// budget that is already gone.
			timeout = Math.trunc(this.config.timeout - elapsedMs);
			if (timeout <= 0) throw this.timeoutError(true);
		}

		// Host callbacks are ivm.Callback instances: inside the isolate they
		// arrive as plain functions with structured-clone marshaling, so the
		// runtime invokes them directly. isolated-vm frees a callback only at the
		// next isolated-vm call in the process, even after the isolate is disposed.
		// So the callbacks read the data from a resolver that `finally` disposes.
		const resolver = new HostDataResolver(data);
		const budget = batchReadBudget(this.config.memoryLimit, BATCH_READ_LIMITS);

		try {
			const getValueAtPath = this.createGetValueAtPathRef(resolver);
			const getArrayElement = this.createGetArrayElementRef(resolver);
			const callHost = this.createCallHostRef(resolver);
			const readBatch = this.createReadBatchRef(resolver, budget);
			const timezone = options?.timezone ? safeStringify(options.timezone) : 'undefined';

			// Wrap transformed code so 'this' === the closure-scoped context.
			// Tournament generates: this.$json.email, this.$items(), etc.
			// buildContext() creates a fresh context with lazy proxies from the
			// closure-scoped callback references — no globals touched. The bundle
			// is passed as a single object so adding typed RPCs doesn't churn the
			// evalClosureSync signature; new operations land as new schemas in
			// bridge-messages.ts and new cases in the callHost dispatcher.
			// The outer try-catch serializes errors into a sentinel object and returns
			// it as the result. Errors from host callbacks arrive as sentinels already
			// (via serializeError), so we pass them through. This avoids a round-trip
			// callback and keeps Error reconstruction on the host side only.
			const wrappedCode = `
var __ctx = buildContext({
  getValueAtPath: $0,
  getArrayElement: $1,
  callHost: $2,
  readBatch: $3,
}, ${timezone});
try {
  var __result = (function() {
    ${code}
  }).call(__ctx);
  return __prepareForTransfer(__result);
} catch(e) {
  if (e && e.__isError) return e;
  if (e == null) return { __isError: true, name: "Error", message: String(e), stack: "", extra: {} };
  var extra = {};
  for (var k in e) {
    if (Object.prototype.hasOwnProperty.call(e, k) && k !== "name" && k !== "message" && k !== "stack") extra[k] = e[k];
  }
  return {
    __isError: true,
    name: e.name || "Error",
    message: e.message || "",
    stack: e.stack || "",
    extra: extra
  };
}`;

			const result = this.context.evalClosureSync(
				wrappedCode,
				[getValueAtPath, getArrayElement, callHost, readBatch],
				{ result: { copy: true }, timeout },
			);

			if (isErrorSentinel(result)) {
				throw reconstructError(result);
			}

			this.logger.debug('[IsolatedVmBridge] Expression executed successfully');

			// The structured clone above drops the prototype of a class instance, so
			// rebuild the luxon and Error instances from the markers the isolate sent.
			return unwrapTransferredValue(result);
		} catch (error) {
			// Re-throw reconstructed errors as-is.
			// Note: TypeError is intentionally NOT included here — the isolate's
			// E() handler swallows TypeErrors (failed attack attempts return undefined),
			// so TypeErrors from host callbacks should also go through the generic
			// wrapping for consistent behavior.
			if (
				error instanceof Error &&
				(error.name === 'ExpressionError' || error.name === 'ExpressionExtensionError')
			) {
				throw error;
			}
			const errorMessage = error instanceof Error ? error.message : String(error);
			if (errorMessage.includes('Script execution timed out')) {
				throw this.timeoutError(nested);
			}
			if (errorMessage.includes('memory limit')) {
				throw new MemoryLimitError(
					`Expression exceeded memory limit of ${this.config.memoryLimit}MB`,
					{},
				);
			}
			throw new Error(`Expression evaluation failed: ${errorMessage}`);
		} finally {
			resolver.dispose();
		}
	}

	/**
	 * Always names the configured limit, never the reduced budget a nested call
	 * ran on — reporting "timed out after 137ms" would misstate the limit.
	 */
	private timeoutError(nested: boolean): TimeoutError {
		return new TimeoutError(
			nested
				? `Nested expressions timed out after sharing the ${this.config.timeout}ms limit`
				: `Expression timed out after ${this.config.timeout}ms`,
			{},
		);
	}

	/**
	 * Dispose of the isolate and free resources.
	 *
	 * After disposal, the bridge cannot be used again.
	 */
	async dispose(): Promise<void> {
		if (this.disposed) {
			return;
		}

		// Dispose isolate (this also disposes all contexts, references, etc.)
		if (!this.isolate.isDisposed) {
			this.isolate.dispose();
		}

		this.disposed = true;
		this.initialized = false;

		this.logger.debug('[IsolatedVmBridge] Disposed');
	}

	/**
	 * Check if the bridge has been disposed.
	 *
	 * @returns true if disposed, false otherwise
	 */
	isDisposed(): boolean {
		return this.disposed || this.isolate.isDisposed;
	}
}
