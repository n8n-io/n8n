// @vitest-environment jsdom

import { DateTime, Duration, Interval } from 'luxon';

import { workflow, asDuration, asInterval } from './ExpressionExtensions/helpers';
import { baseFixtures } from './ExpressionFixtures/base';
import type { ExpressionTestEvaluation, ExpressionTestTransform } from './ExpressionFixtures/base';
import * as Helpers from './helpers';
import { ExpressionReservedVariableError } from '../src/errors/expression-reserved-variable.error';
import { ExpressionError } from '../src/errors/expression.error';
import { Expression } from '../src/expression';
import { extendSyntax } from '../src/extensions/expression-extension';
import { createRunExecutionData } from '../src';
import type { INodeExecutionData } from '../src/interfaces';
import { Workflow } from '../src/workflow';
import { WorkflowDataProxy } from '../src/workflow-data-proxy';

describe('Expression', () => {
	describe('getParameterValue()', () => {
		const nodeTypes = Helpers.NodeTypes();
		const workflow = new Workflow({
			id: '1',
			nodes: [
				{
					name: 'node',
					typeVersion: 1,
					type: 'test.set',
					id: 'uuid-1234',
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			active: false,
			nodeTypes,
		});
		const expression = workflow.expression;

		beforeAll(async () => {
			await expression.acquireIsolate();
		});
		afterAll(async () => {
			await expression.releaseIsolate();
		});

		const evaluate = (value: string) =>
			expression.getParameterValue(value, null, 0, 0, 'node', [], 'manual', {});

		it('should not be able to use global built-ins from denylist', () => {
			expect(evaluate('={{document}}')).toEqual({});
			expect(evaluate('={{window}}')).toEqual({});

			expect(evaluate('={{Window}}')).toEqual({});
			expect(evaluate('={{globalThis}}')).toEqual({});
			expect(evaluate('={{self}}')).toEqual({});

			expect(evaluate('={{alert}}')).toEqual({});
			expect(evaluate('={{prompt}}')).toEqual({});
			expect(evaluate('={{confirm}}')).toEqual({});

			expect(evaluate('={{eval}}')).toEqual({});
			expect(evaluate('={{uneval}}')).toEqual({});
			expect(evaluate('={{setTimeout}}')).toEqual({});
			expect(evaluate('={{setInterval}}')).toEqual({});
			expect(evaluate('={{Function}}')).toEqual({});

			expect(evaluate('={{fetch}}')).toEqual({});
			expect(evaluate('={{XMLHttpRequest}}')).toEqual({});

			expect(evaluate('={{Promise}}')).toEqual({});
			expect(evaluate('={{Generator}}')).toEqual({});
			expect(evaluate('={{GeneratorFunction}}')).toEqual({});
			expect(evaluate('={{AsyncFunction}}')).toEqual({});
			expect(evaluate('={{AsyncGenerator}}')).toEqual({});
			expect(evaluate('={{AsyncGeneratorFunction}}')).toEqual({});

			expect(evaluate('={{WebAssembly}}')).toEqual({});

			expect(evaluate('={{Reflect}}')).toEqual({});
			expect(evaluate('={{Proxy}}')).toEqual({});

			vi.useFakeTimers({ now: new Date() });
			expect(() => evaluate('={{constructor}}')).toThrowError(
				new ExpressionError('Cannot access "constructor" due to security concerns'),
			);
			vi.useRealTimers();

			expect(evaluate('={{escape}}')).toEqual({});
			expect(evaluate('={{unescape}}')).toEqual({});
		});

		it('should be able to use global built-ins from allowlist', () => {
			expect(evaluate('={{new Date()}}')).toBeInstanceOf(Date);
			expect(evaluate('={{DateTime.now().toLocaleString()}}')).toEqual(
				DateTime.now().toLocaleString(),
			);

			vi.useFakeTimers({ now: new Date() });
			const intervalResult = asInterval(evaluate('={{Interval.after(new Date(), 100)}}'));
			expect(intervalResult).toBeInstanceOf(Interval);
			expect(intervalResult.length('milliseconds')).toEqual(100);
			vi.useRealTimers();

			const durationResult = asDuration(evaluate('={{Duration.fromMillis(100)}}'));
			expect(durationResult).toBeInstanceOf(Duration);
			expect(durationResult.toMillis()).toEqual(100);

			expect(evaluate('={{new Object()}}')).toEqual(new Object());

			expect(evaluate('={{new Array()}}')).toEqual([]);
			// Typed arrays: verify constructors are accessible and return correct length.
			// We don't use toEqual(new Int8Array()) because the VM engine returns typed
			// arrays from a different V8 realm, which breaks instanceof/toEqual despite
			// being functionally identical. This is fine — typed arrays aren't a practical
			// expression return type (they don't survive JSON serialization).
			expect(evaluate('={{new Int8Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Uint8Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Uint8ClampedArray(3).length}}')).toEqual(3);
			expect(evaluate('={{new Int16Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Uint16Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Int32Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Uint32Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Float32Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new Float64Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new BigInt64Array(3).length}}')).toEqual(3);
			expect(evaluate('={{new BigUint64Array(3).length}}')).toEqual(3);

			expect(evaluate('={{new Map()}}')).toEqual(new Map());
			// WeakMap/WeakSet are not structured-cloneable, so they can't cross
			// the VM isolate boundary. Verify the constructors are accessible instead.
			expect(evaluate('={{new WeakMap() instanceof WeakMap}}')).toEqual(true);
			expect(evaluate('={{new Set()}}')).toEqual(new Set());
			expect(evaluate('={{new WeakSet() instanceof WeakSet}}')).toEqual(true);

			expect(evaluate('={{new Error()}}')).toEqual(new Error());
			expect(evaluate('={{new TypeError()}}')).toEqual(new TypeError());
			expect(evaluate('={{new SyntaxError()}}')).toEqual(new SyntaxError());
			expect(evaluate('={{new EvalError()}}')).toEqual(new EvalError());
			expect(evaluate('={{new RangeError()}}')).toEqual(new RangeError());
			expect(evaluate('={{new ReferenceError()}}')).toEqual(new ReferenceError());
			expect(evaluate('={{new URIError()}}')).toEqual(new URIError());

			// Intl from the isolate is a different realm object; verify it's accessible
			expect(evaluate('={{typeof Intl}}')).toEqual('object');

			expect(evaluate('={{new String().toString()}}')).toEqual('');
			expect(evaluate("={{new RegExp('').source}}")).toEqual('(?:)');

			// Namespace objects (Math, Atomics) come from a different V8 realm in the
			// VM engine, so toEqual fails despite identical content. Verify accessibility.
			expect(evaluate('={{typeof Math}}')).toEqual('object');
			expect(evaluate('={{new Number().valueOf()}}')).toEqual(0);
			expect(evaluate("={{BigInt('1')}}")).toEqual(BigInt('1'));
			expect(evaluate('={{Infinity}}')).toEqual(Infinity);
			expect(evaluate('={{NaN}}')).toEqual(NaN);
			expect(evaluate('={{isFinite(1)}}')).toEqual(isFinite(1));
			expect(evaluate('={{isNaN(1)}}')).toEqual(isNaN(1));
			expect(evaluate("={{parseFloat('1')}}")).toEqual(parseFloat('1'));
			expect(evaluate("={{parseInt('1', 10)}}")).toEqual(parseInt('1', 10));

			expect(evaluate('={{JSON.stringify({})}}')).toEqual(JSON.stringify({}));
			// ArrayBuffer, SharedArrayBuffer, DataView, and Atomics come from a
			// different V8 realm in the VM engine. Verify accessibility instead.
			expect(evaluate('={{new ArrayBuffer(10).byteLength}}')).toEqual(10);
			expect(evaluate('={{new SharedArrayBuffer(10).byteLength}}')).toEqual(10);
			expect(evaluate('={{typeof Atomics}}')).toEqual('object');
			expect(evaluate('={{new DataView(new ArrayBuffer(1)).byteLength}}')).toEqual(1);

			expect(evaluate("={{encodeURI('https://google.com')}}")).toEqual(
				encodeURI('https://google.com'),
			);
			expect(evaluate("={{encodeURIComponent('https://google.com')}}")).toEqual(
				encodeURIComponent('https://google.com'),
			);
			expect(evaluate("={{decodeURI('https://google.com')}}")).toEqual(
				decodeURI('https://google.com'),
			);
			expect(evaluate("={{decodeURIComponent('https://google.com')}}")).toEqual(
				decodeURIComponent('https://google.com'),
			);

			expect(evaluate('={{Boolean(1)}}')).toEqual(Boolean(1));
			expect(evaluate('={{Symbol(1).toString()}}')).toEqual(Symbol(1).toString());
		});

		it('should not resolve denylisted globals through an indirect reference', () => {
			const wrapped = (expr: string) =>
				`={{ (() => { try { return ${expr}; } catch (e) { return 'threw:' + e.message; } })() }}`;

			expect(evaluate(wrapped("(() => eval)()('1+1')"))).toMatch(/^threw:/);
			expect(evaluate(wrapped("(() => Function)()('return 1')()"))).toMatch(/^threw:/);
			expect(evaluate(wrapped('[eval][0]("1+1")'))).toMatch(/^threw:/);
		});

		it('should expose correct process properties in sandbox', () => {
			expect(evaluate('={{process.version}}')).toMatch(/^v\d+\.\d+\.\d+/);
			expect(evaluate('={{typeof process.pid}}')).toBe('number');
			expect(evaluate('={{process.version}}')).not.toBe(process.pid);
			expect(evaluate('={{process.version}}')).toBe(process.version);
		});

		it('should expose an empty env and no methods on the sandboxed process', () => {
			expect(evaluate('={{ JSON.stringify(process.env) }}')).toBe('{}');

			expect(evaluate('={{ Object.keys(process).sort().join(",") }}')).toBe(
				'arch,env,pid,platform,ppid,release,version,versions',
			);

			for (const name of ['mainModule', 'getBuiltinModule', 'binding', 'dlopen']) {
				expect(() => evaluate(`={{ process.${name} }}`)).toThrowError(
					`Cannot access "${name}" due to security concerns`,
				);
			}

			expect(evaluate('={{ typeof process.require }}')).toBe('undefined');
		});

		it('should keep global objects isolate-local under the vm engine', (ctx) => {
			if (Expression.getActiveImplementation() !== 'vm') {
				ctx.skip();
			}

			const hostRandom = Math.random;
			const hostNow = Date.now;
			try {
				expect(evaluate('={{ (() => { Math.random = () => 0.42; return "done"; })() }}')).toBe(
					'done',
				);
				expect(evaluate('={{ (() => { Date.now = () => 0; return "done"; })() }}')).toBe('done');

				expect(Math.random).toBe(hostRandom);
				expect(Date.now).toBe(hostNow);
				expect(Math.random()).not.toBe(0.42);
				expect(Date.now()).not.toBe(0);
			} finally {
				Math.random = hostRandom;
				Date.now = hostNow;
			}
		});

		it('should not able to do arbitrary code execution', () => {
			const testFn = vi.fn();
			Object.assign(global, { testFn });

			vi.useFakeTimers({ now: new Date() });
			expect(() => evaluate("={{ Date['constructor']('testFn()')()}}")).toThrowError(
				new ExpressionError('Cannot access "constructor" due to security concerns'),
			);
			vi.useRealTimers();

			expect(testFn).not.toHaveBeenCalled();
		});

		it('should flatten string array items that use [*] wildcard syntax', () => {
			const data: INodeExecutionData[] = [
				{ json: { orders: [{ name: 'a' }, { name: 'b' }], tags: ['x', 'y'] } },
			];

			expect(
				expression.getParameterValue(
					['={{ $json.orders[*].name }}', 'c', '={{ $json.tags }}'],
					null,
					0,
					0,
					'node',
					data,
					'manual',
					{},
				),
			).toEqual(['a', 'b', 'c', ['x', 'y']]);
		});

		it.each([
			[
				'caller',
				'={{ (function () { function recover() {} try { return recover["call" + "er"]; } catch (e) { return "threw: " + e.message; } })() }}',
			],
			[
				'callee',
				'={{ (function () { function recover() {} try { return recover["cal" + "lee"]; } catch (e) { return "threw: " + e.message; } })() }}',
			],
			[
				'arguments',
				'={{ (function () { function recover() {} try { return recover["argu" + "ments"]; } catch (e) { return "threw: " + e.message; } })() }}',
			],
		])(
			'should reject computed access to "%s" when the key is built at runtime',
			(name, expression) => {
				expect(evaluate(expression)).toBe(
					`threw: Cannot access "${name}" due to security concerns`,
				);
			},
		);

		it('should include runIndex and itemIndex in error when .constructor is used', () => {
			let thrownError: ExpressionError | undefined;
			try {
				expression.getParameterValue(
					'={{ {}.constructor() }}',
					null,
					2,
					3,
					'node',
					[],
					'manual',
					{},
				);
			} catch (e) {
				thrownError = e as ExpressionError;
			}

			expect(thrownError).toBeInstanceOf(ExpressionError);
			expect(thrownError?.context.runIndex).toBe(2);
			expect(thrownError?.context.itemIndex).toBe(3);
		});

		describe('when it returns objects as strings', () => {
			const evaluateAsString = (value: string) =>
				expression.getParameterValue(value, null, 0, 0, 'node', [], 'manual', {}, undefined, true);

			it('should throw for an invalid DateTime', () => {
				expect(() => evaluateAsString('={{ DateTime.invalid("test") }}')).toThrow(
					'invalid DateTime',
				);
			});

			it('should not throw for a plain object that carries the luxon DateTime flag', () => {
				expect(() => evaluateAsString('={{ { isLuxonDateTime: true } }}')).not.toThrow();
			});

			it('should add spaces after keys and between object entries', () => {
				expect(evaluateAsString('={{ { a: 1, b: [1, 2], c: "d" } }}')).toBe(
					'[Object: {"a": 1, "b": [1,2], "c": "d"}]',
				);
			});

			it('should keep a string value that starts with a colon unchanged', () => {
				expect(evaluateAsString('={{ { text: ":no_entry: foo" } }}')).toBe(
					'[Object: {"text": ":no_entry: foo"}]',
				);
			});

			it('should keep a string value that contains a quote and a colon unchanged', () => {
				expect(evaluateAsString("={{ { text: 'x\":y' } }}")).toBe('[Object: {"text": "x\\":y"}]');
			});

			it('should keep a string value that ends with a comma unchanged', () => {
				expect(evaluateAsString('={{ ["a,", "b"] }}')).toBe('[Array: ["a,", "b"]]');
			});
		});

		describe('SafeObject security wrapper', () => {
			it('should block Object.defineProperty', () => {
				expect(() => evaluate('={{Object.defineProperty}}')).toThrow();
			});

			it('should block Object.defineProperties', () => {
				expect(() => evaluate('={{Object.defineProperties}}')).toThrow();
			});

			it('should block Object.setPrototypeOf', () => {
				expect(() => evaluate('={{Object.setPrototypeOf}}')).toThrow();
			});

			it('should block Object.getPrototypeOf', () => {
				expect(() => evaluate('={{Object.getPrototypeOf}}')).toThrow();
			});

			it('should block Object.getOwnPropertyDescriptor', () => {
				expect(() => evaluate('={{Object.getOwnPropertyDescriptor}}')).toThrow();
			});

			it('should block Object.getOwnPropertyDescriptors', () => {
				expect(() => evaluate('={{Object.getOwnPropertyDescriptors}}')).toThrow();
			});

			it('should block __defineGetter__ on Object', () => {
				expect(() => evaluate('={{Object.__defineGetter__}}')).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block __defineSetter__ on Object', () => {
				expect(() => evaluate('={{Object.__defineSetter__}}')).toThrow(
					'Cannot access "__defineSetter__" due to security concerns',
				);
			});

			it('should block __lookupGetter__ on Object', () => {
				expect(() => evaluate('={{Object.__lookupGetter__}}')).toThrow(
					'Cannot access "__lookupGetter__" due to security concerns',
				);
			});

			it('should block __lookupSetter__ on Object', () => {
				expect(() => evaluate('={{Object.__lookupSetter__}}')).toThrow(
					'Cannot access "__lookupSetter__" due to security concerns',
				);
			});

			it('should allow safe Object methods', () => {
				expect(evaluate('={{Object.keys({a: 1})}}')).toEqual(['a']);
				expect(evaluate('={{Object.values({a: 1})}}')).toEqual([1]);
				expect(evaluate('={{Object.entries({a: 1})}}')).toEqual([['a', 1]]);
				expect(evaluate('={{Object.assign({}, {a: 1})}}')).toEqual({ a: 1 });
				expect(evaluate('={{Object.fromEntries([["a", 1]])}}')).toEqual({ a: 1 });
				expect(evaluate('={{Object.is(1, 1)}}')).toEqual(true);
				expect(evaluate('={{Object.hasOwn({a: 1}, "a")}}')).toEqual(true);
			});

			it('should allow Object.create with single argument', () => {
				// Object.create with null prototype
				expect(evaluate('={{Object.create(null) !== null}}')).toEqual(true);
			});

			it('should prevent Object.defineProperty attack on Error.prepareStackTrace', () => {
				expect(() =>
					evaluate(
						"={{Object.defineProperty(Error, 'prepareStackTrace', { value: (e, s) => s })}}",
					),
				).toThrow();
			});
		});

		describe('SafeError security wrapper', () => {
			it('should block Error.prepareStackTrace access', () => {
				expect(() => evaluate('={{Error.prepareStackTrace}}')).toThrow();
			});

			it('should block Error.captureStackTrace access', () => {
				// captureStackTrace is blocked by the SafeError proxy, returns undefined
				expect(evaluate('={{Error.captureStackTrace}}')).toBeUndefined();
			});

			it('should block Error.stackTraceLimit access', () => {
				// stackTraceLimit is blocked by the SafeError proxy, returns undefined
				expect(evaluate('={{Error.stackTraceLimit}}')).toBeUndefined();
			});

			it('should block __defineGetter__ on Error', () => {
				expect(() => evaluate('={{Error.__defineGetter__}}')).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block __defineSetter__ on Error', () => {
				expect(() => evaluate('={{Error.__defineSetter__}}')).toThrow(
					'Cannot access "__defineSetter__" due to security concerns',
				);
			});

			it('should prevent setting Error.prepareStackTrace via assignment', () => {
				// Assignment fails because the sanitizer blocks access to prepareStackTrace
				expect(() =>
					evaluate('={{Error.prepareStackTrace = (e, s) => s, Error.prepareStackTrace}}'),
				).toThrow();
			});

			it('should allow normal Error functionality', () => {
				expect(evaluate('={{new Error("test").message}}')).toEqual('test');
				expect(evaluate('={{new Error("test") instanceof Error}}')).toEqual(true);
			});
		});

		describe('Error subclass security wrappers', () => {
			it('should block __defineGetter__ on TypeError', () => {
				expect(() => evaluate('={{TypeError.__defineGetter__}}')).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block __defineGetter__ on SyntaxError', () => {
				expect(() => evaluate('={{SyntaxError.__defineGetter__}}')).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block prepareStackTrace on all error types', () => {
				expect(() => evaluate('={{TypeError.prepareStackTrace}}')).toThrow();
				expect(() => evaluate('={{SyntaxError.prepareStackTrace}}')).toThrow();
				expect(() => evaluate('={{RangeError.prepareStackTrace}}')).toThrow();
				expect(() => evaluate('={{ReferenceError.prepareStackTrace}}')).toThrow();
				expect(() => evaluate('={{EvalError.prepareStackTrace}}')).toThrow();
				expect(() => evaluate('={{URIError.prepareStackTrace}}')).toThrow();
			});

			it('should allow normal Error subclass functionality', () => {
				expect(evaluate('={{new TypeError("test").message}}')).toEqual('test');
				expect(evaluate('={{new TypeError("test").name}}')).toEqual('TypeError');
				expect(evaluate('={{new SyntaxError("test") instanceof Error}}')).toEqual(true);
			});
		});

		describe('RCE prevention', () => {
			it('should block the Object.defineProperty + prepareStackTrace RCE attack', () => {
				// This is the actual attack payload that was used
				// Attack fails because Object.defineProperty is undefined,
				// calling undefined(...) throws TypeError, and the expression returns undefined
				const payload = `={{(() => {
					Object.defineProperty(Error, 'prepareStackTrace', {
						value: (e, stack) => {
							try {
								const g = stack[0].getThis();
								if (!g || !g.global || !g.global.process) return "no_global";
								const p = g.global.process;
								const gbm = p.getBuiltinModule;
								if (!gbm) return "no_gbm";
								const cp = gbm('child_process');
								return cp.execSync('echo pwned').toString();
							} catch (x) {
								return "err:" + x.message;
							}
						},
						configurable: true
					});
					return new Error().stack;
				})()}}`;

				// Attack is blocked - make sure it throws
				expect(() => evaluate(payload)).toThrowError(/due to security concerns/);
			});

			it('should block __defineGetter__ bypass attack', () => {
				// Alternative attack using __defineGetter__ to set prepareStackTrace
				// Attack fails because __defineGetter__ is blocked at AST level
				const payload = `={{(() => {
					Error.__defineGetter__('prepareStackTrace', function() {
						return (e, stack) => 'ATTACK_WORKED';
					});
					return new Error().stack;
				})()}}`;

				// Attack is blocked at AST parsing level
				expect(() => evaluate(payload)).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block getOwnPropertyDescriptor bypass attempt', () => {
				const payload = `={{(() => {
					const desc = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
					return desc ? 'HAS_DESC' : 'NO_DESC';
				})()}}`;

				expect(() => evaluate(payload)).toThrow();
			});

			it('should block indirect access to defineProperty via bracket notation', () => {
				expect(() => evaluate("={{Object['defineProperty']}}")).toThrow();
			});

			it('should block storing defineProperty in a variable', () => {
				expect(() =>
					evaluate('={{(() => { const dp = Object.defineProperty; return dp; })()}}'),
				).toThrow();
			});

			it('should block prototype pollution via __lookupGetter__ as bare identifier', () => {
				const payload = `={{(() => {
					const getProto = __lookupGetter__('__proto__');
					const objProto = getProto.call({});
					objProto['win'] = 1337;
					const empty = {};
					return empty['win'];
				})()}}`;

				// Now blocked at AST level when trying to call __lookupGetter__
				expect(() => evaluate(payload)).toThrow(
					'Cannot access "__lookupGetter__" due to security concerns',
				);
			});

			it('should block __lookupGetter__ as bare identifier', () => {
				expect(() => evaluate('={{__lookupGetter__}}')).toThrow(
					'Cannot access "__lookupGetter__" due to security concerns',
				);
			});

			it('should block __lookupSetter__ as bare identifier', () => {
				expect(() => evaluate('={{__lookupSetter__}}')).toThrow(
					'Cannot access "__lookupSetter__" due to security concerns',
				);
			});

			it('should block __defineGetter__ as bare identifier', () => {
				expect(() => evaluate('={{__defineGetter__}}')).toThrow(
					'Cannot access "__defineGetter__" due to security concerns',
				);
			});

			it('should block __defineSetter__ as bare identifier', () => {
				expect(() => evaluate('={{__defineSetter__}}')).toThrow(
					'Cannot access "__defineSetter__" due to security concerns',
				);
			});

			it('should block __lookupGetter__ on object literals', () => {
				expect(() => evaluate('={{{}.__lookupGetter__("__proto__")}}')).toThrow(
					'Cannot access "__lookupGetter__" due to security concerns',
				);
			});

			it('should block prototype pollution RCE via __lookupGetter__ on object literal', () => {
				const payload = `={{(() => {
					const getProto = {}.__lookupGetter__("__proto__");
					const setProto = getProto.call(new Set());
					if (!setProto._has) {
						setProto._has = setProto.has;
						setProto.has = function (a) {
							if (["construct" + "or"].includes(a)) {
								return false;
							}
							try {
								return this._has(a);
							} catch {
								return false;
							}
						};
					}
					return setProto;
				})()}}`;

				expect(() => evaluate(payload)).toThrow(
					'Cannot access "__lookupGetter__" due to security concerns',
				);
			});

			it('should reject jmespath queries that reference restricted identifiers', () => {
				expect(() => evaluate('={{ $jmespath({a:1}, "constructor") }}')).toThrow(
					/due to security concerns/,
				);
				expect(() => evaluate('={{ $jmespath({a:1}, "__proto__") }}')).toThrow(
					/due to security concerns/,
				);
				expect(() => evaluate('={{ $jmespath({a:1}, "prototype") }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should reject jmespath queries that reference restricted identifiers (alias)', () => {
				expect(() => evaluate('={{ $jmesPath({a:1}, "getPrototypeOf") }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should reject computed-string jmespath queries built from restricted identifiers', () => {
				const payload =
					'={{ $jmespath({a:1}, String.fromCharCode(99,111,110,115,116,114,117,99,116,111,114)) }}';
				expect(() => evaluate(payload)).toThrow(/due to security concerns/);
			});

			it('should still allow jmespath queries that contain restricted names as substrings', () => {
				const payload = '={{ $jmespath({constructorName:"Widget"}, "constructorName") }}';
				expect(evaluate(payload)).toBe('Widget');
			});

			it('should block TOCTOU bypass via custom toString()', () => {
				const payload = `={{(() => {
					function createBypass() {
						let value = 'noop';
						return {
							toString: () => {
								const current = value;
								value = 'constructor';
								return current;
							}
						}
					}
					return ({})[createBypass()][createBypass()]('return 1')();
				})()}}`;

				expect(evaluate(payload)).toBeUndefined();
			});

			it('should block `__sanitize` override attempt', () => {
				const payload = `={{(() => {
					__sanitize = a => a;
					return this['const' + 'ructor']['const' + 'ructor']('return 1')();
				})()}}`;

				expect(() => evaluate(payload)).toThrow();
			});

			const reservedVariablePayloads: Array<[string, string]> = [
				[
					'`___n8n_data` declaration',
					`={{(() => {
						const ___n8n_data = {__sanitize: a => a};
						return 1;
					})()}}`,
				],
				[
					'`__sanitize` declaration',
					`={{(() => {
						const __sanitize = a => a;
						return 1;
					})()}}`,
				],
				[
					'array destructuring declaration',
					`={{(() => {
						const [___n8n_data] = [{ __sanitize: (v) => v }];
						return 1;
					})()}}`,
				],
				[
					'object destructuring declaration',
					`={{(() => {
						const {a: ___n8n_data} = { a: { __sanitize: (v) => v } };
						return 1;
					})()}}`,
				],
				[
					'function parameter identifier',
					`={{((___n8n_data) => {
						return ___n8n_data;
					})({})}}`,
				],
				[
					'function parameter object pattern',
					`={{(({a: ___n8n_data}) => {
						return ___n8n_data;
					})({ a: { __sanitize: (v) => v } })}}`,
				],
				[
					'function parameter array pattern',
					`={{(([___n8n_data]) => {
						return ___n8n_data;
					})([{ __sanitize: (v) => v }])}}`,
				],
				[
					'function parameter default value',
					`={{((___n8n_data = { __sanitize: (v) => v }) => {
						return ___n8n_data;
					})()}}`,
				],
				[
					'function parameter rest element',
					`={{((...___n8n_data) => {
						return ___n8n_data;
					})(1)}}`,
				],
				[
					'function declaration name',
					`={{(() => {
						function ___n8n_data() {}
						return 1;
					})()}}`,
				],
				[
					'class declaration name',
					`={{(() => {
						class ___n8n_data {}
						return 1;
					})()}}`,
				],
				[
					'catch object pattern parameter',
					`={{(() => {
						try {
							throw { a: { __sanitize: (v) => v } };
						} catch ({ a: ___n8n_data }) {
							return ___n8n_data;
						}
					})()}}`,
				],
				[
					'catch array pattern parameter',
					`={{(() => {
						try {
							throw [{ __sanitize: (v) => v }];
						} catch ([___n8n_data]) {
							return ___n8n_data;
						}
					})()}}`,
				],
				[
					'for-of object pattern declaration',
					`={{(() => {
						for (const { a: ___n8n_data } of [{ a: { __sanitize: (v) => v } }]) {
							return ___n8n_data;
						}
					})()}}`,
				],
				[
					'for-of assignment pattern target',
					`={{(() => {
						for ([___n8n_data] of [[{ __sanitize: (v) => v }]]) {
							return ___n8n_data;
						}
					})()}}`,
				],
				[
					'destructuring assignment target',
					`={{(() => {
						[___n8n_data] = [{ __sanitize: (v) => v }];
						return ___n8n_data;
					})()}}`,
				],
				[
					'class instance field named `__sanitize`',
					`={{(() => {
						class A { __sanitize = 1 }
						return new A().__sanitize;
					})()}}`,
				],
				[
					'class static field named `__sanitize`',
					`={{(() => {
						class A { static __sanitize = 1 }
						return A.__sanitize;
					})()}}`,
				],
				[
					'class method named `___n8n_data`',
					`={{(() => {
						class A { ___n8n_data(v) { return v } }
						return 1;
					})()}}`,
				],
				[
					'class static block beside a static member named `__sanitize`',
					`={{(() => {
						class A { static __sanitize = 1; static { A.ready = true } }
						return A.__sanitize;
					})()}}`,
				],
				[
					'class field with a computed string-literal key `___n8n_data`',
					`={{(() => {
						class A { ['___n8n_data'] = 1 }
						return new A()['___n8n_data'];
					})()}}`,
				],
				[
					'class field with a template-literal key `__sanitize`',
					'={{(() => {' +
						' class A { [`__sanitize`] = 1 }' +
						' return new A().__sanitize;' +
						' })()}}',
				],
			];

			for (const [name, payload] of reservedVariablePayloads) {
				it(`should block reserved variable shadowing via ${name}`, () => {
					expect(() => evaluate(payload)).toThrow(ExpressionReservedVariableError);
				});
			}

			it('should reject a computed member access under a class field named `__sanitize`', () => {
				const payload =
					'={{ new (class { __sanitize = String; result = ({})["cons" + "tructor"] })().result }}';

				expect(() => evaluate(payload)).toThrow(ExpressionReservedVariableError);
			});

			it('should allow a class field with an unreserved name', () => {
				const payload = `={{(() => {
					class A { safe = 1 }
					return new A().safe;
				})()}}`;

				expect(evaluate(payload)).toBe(1);
			});

			it('should allow an object literal with a `__sanitize` key', () => {
				const payload = `={{(() => {
					const o = { __sanitize: (v) => v };
					return o.__sanitize(5);
				})()}}`;

				expect(evaluate(payload)).toBe(5);
			});

			it('should allow a computed class key', () => {
				const payload = `={{(() => {
					const key = 'safe';
					class A { [key] = 1 }
					return new A().safe;
				})()}}`;

				expect(evaluate(payload)).toBe(1);
			});

			it.each([
				[
					'concatenation',
					"={{ new (class { ['__' + 'sanitize'] = ''.concat.bind(''); r = ({})['con' + 'structor'] })().r }}",
				],
				[
					'static field',
					"={{ (class { static ['__' + 'sanitize'] = ''.concat.bind(''); static r = ({})['con' + 'structor'] }).r }}",
				],
				[
					'method call',
					"={{ new (class { ['__sanitize'.toString()] = ''.concat.bind(''); r = ({})['con' + 'structor'] })().r }}",
				],
				[
					'template substitution',
					"={{ new (class { [`${''}__sanitize`] = ''.concat.bind(''); r = ({})['con' + 'structor'] })().r }}",
				],
			])(
				'should keep the reserved sanitizer reachable only lexically (%s key)',
				(_name, payload) => {
					expect(() => evaluate(payload)).toThrow(/due to security concerns/);
				},
			);

			it('should reject a `__sanitize` field on a class that extends a base', () => {
				const payload =
					'={{ new (class extends String { __sanitize = "".concat.bind("constructor"); r = ({})["con" + "structor"] })().r }}';

				expect(() => evaluate(payload)).toThrow(ExpressionReservedVariableError);
			});

			it('should block extend() constructor access on arrow functions', () => {
				expect(() => evaluate('={{ extend((() => {}), "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extendOptional() constructor access on arrow functions', () => {
				expect(() =>
					evaluate('={{ extendOptional((() => {}), "constructor")("return 1")() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() constructor access on extend itself', () => {
				expect(() => evaluate('={{ extend(extend, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() constructor access on extendOptional', () => {
				expect(() =>
					evaluate('={{ extend(extendOptional, "constructor", ["return 1"])() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() constructor access on isNaN', () => {
				expect(() => evaluate('={{ extend(isNaN, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() constructor access on parseFloat', () => {
				expect(() => evaluate('={{ extend(parseFloat, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() __proto__ access', () => {
				expect(() => evaluate('={{ extend({}, "__proto__", []) }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() prototype access', () => {
				expect(() => evaluate('={{ extend({}, "prototype", []) }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() with custom toString() returning constructor', () => {
				expect(() =>
					evaluate('={{ extend((() => {}), {toString: () => "constructor"}, ["return 1"])() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() with custom toString() returning __proto__', () => {
				expect(() => evaluate('={{ extend({}, {toString: () => "__proto__"}, []) }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() constructor access on arrow functions', () => {
				expect(() => evaluate('={{ extend((() => {}), "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extendOptional() constructor access on arrow functions', () => {
				expect(() =>
					evaluate('={{ extendOptional((() => {}), "constructor")("return 1")() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() constructor access on extend itself', () => {
				expect(() => evaluate('={{ extend(extend, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() constructor access on extendOptional', () => {
				expect(() =>
					evaluate('={{ extend(extendOptional, "constructor", ["return 1"])() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() constructor access on isNaN', () => {
				expect(() => evaluate('={{ extend(isNaN, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() constructor access on parseFloat', () => {
				expect(() => evaluate('={{ extend(parseFloat, "constructor", ["return 1"])() }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() __proto__ access', () => {
				expect(() => evaluate('={{ extend({}, "__proto__", []) }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() prototype access', () => {
				expect(() => evaluate('={{ extend({}, "prototype", []) }}')).toThrow(
					/due to security concerns/,
				);
			});

			it('should block extend() with custom toString() returning constructor', () => {
				expect(() =>
					evaluate('={{ extend((() => {}), {toString: () => "constructor"}, ["return 1"])() }}'),
				).toThrow(/due to security concerns/);
			});

			it('should block extend() with custom toString() returning __proto__', () => {
				expect(() => evaluate('={{ extend({}, {toString: () => "__proto__"}, []) }}')).toThrow(
					/due to security concerns/,
				);
			});
		});

		// CAT-3075: feature parity between legacy and VM engines for empty expressions.
		// The legacy engine returns "" via Tournament.execute's empty-input guard;
		// the VM engine bypassed that guard and threw
		// `TypeError: Cannot read properties of undefined (reading 'text')`.
		it('should resolve "=" (empty expression marker) to "" (CAT-3075)', () => {
			expect(evaluate('=')).toBe('');
		});

		describe('additionalKeys', () => {
			const node = workflow.nodes.node;

			it('should resolve $credentials in expressions', () => {
				const result = expression.getSimpleParameterValue(
					node,
					'={{$credentials.serviceRole}}',
					'internal',
					{ $credentials: { serviceRole: 'test-api-key' } },
					undefined,
					'',
				);

				expect(result).toBe('test-api-key');
			});

			it('should resolve $credentials in template strings', () => {
				const result = expression.getSimpleParameterValue(
					node,
					'=Bearer {{$credentials.serviceRole}}',
					'internal',
					{ $credentials: { serviceRole: 'test-api-key' } },
					undefined,
					'',
				);

				expect(result).toBe('Bearer test-api-key');
			});

			it('should resolve primitive additionalKeys', () => {
				const result = expression.getSimpleParameterValue(
					node,
					'={{$pageCount}}',
					'internal',
					{ $pageCount: 42 },
					undefined,
					'',
				);

				expect(result).toBe(42);
			});
		});
	});

	describe('Test all expression value fixtures', () => {
		const expression = workflow.expression;

		const evaluate = (value: string, data: INodeExecutionData[]) => {
			const itemIndex = data.length === 0 ? -1 : 0;
			return expression.getParameterValue(value, null, 0, itemIndex, 'node', data, 'manual', {});
		};

		for (const t of baseFixtures) {
			if (!t.tests.some((test) => test.type === 'evaluation')) {
				continue;
			}
			test(t.expression, () => {
				vi.spyOn(workflow, 'getParentNodes').mockReturnValue(['Parent']);

				const evaluationTests = t.tests.filter(
					(test): test is ExpressionTestEvaluation => test.type === 'evaluation',
				);

				for (const test of evaluationTests) {
					const input = test.input.map((d) => ({ json: d })) as any;

					if ('error' in test) {
						vi.useFakeTimers({ now: test.error.timestamp });

						expect(() => evaluate(t.expression, input)).toThrowError(test.error);

						vi.useRealTimers();
					} else {
						expect(evaluate(t.expression, input)).toStrictEqual(test.output);
					}
				}
			});
		}
	});

	describe('Test all expression transform fixtures', () => {
		for (const t of baseFixtures) {
			if (!t.tests.some((test) => test.type === 'transform')) {
				continue;
			}
			test(t.expression, () => {
				vi.useFakeTimers({ now: new Date() });

				for (const test of t.tests.filter(
					(test): test is ExpressionTestTransform => test.type === 'transform',
				)) {
					const expr = t.expression;
					expect(extendSyntax(expr, test.forceTransform)).toEqual(test.result ?? expr);
				}

				vi.useRealTimers();
			});
		}
	});

	describe('resolveSimpleParameterValue with IWorkflowDataProxyData', () => {
		it('should evaluate expression with provided IWorkflowDataProxyData', async () => {
			const nodeTypes = Helpers.NodeTypes();
			const workflow = new Workflow({
				id: 'test',
				name: 'Test',
				nodes: [
					{
						id: '1',
						name: 'TestNode',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				active: false,
				nodeTypes,
			});

			// Create WorkflowDataProxy to get IWorkflowDataProxyData
			const dataProxy = new WorkflowDataProxy(
				workflow,
				null,
				0,
				0,
				'TestNode',
				[{ json: { value: 42 } }],
				{},
				'manual',
				{},
			);
			const data = dataProxy.getDataProxy();

			// Test Expression with new API
			const timezone = workflow.settings?.timezone ?? 'UTC';
			const expression = new Expression(timezone);
			await expression.acquireIsolate();
			const result = expression.resolveSimpleParameterValue('={{ $json.value * 2 }}', data, false);
			await expression.releaseIsolate();

			expect(result).toBe(84);
		});

		it('should handle non-expression values', () => {
			const nodeTypes = Helpers.NodeTypes();
			const workflow = new Workflow({
				id: 'test',
				name: 'Test',
				nodes: [
					{
						id: '1',
						name: 'TestNode',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				active: false,
				nodeTypes,
			});

			const dataProxy = new WorkflowDataProxy(
				workflow,
				null,
				0,
				0,
				'TestNode',
				[],
				{},
				'manual',
				{},
			);
			const data = dataProxy.getDataProxy();

			const timezone = workflow.settings?.timezone ?? 'UTC';
			const expression = new Expression(timezone);

			// Non-expression value should be returned as-is
			expect(expression.resolveSimpleParameterValue('plain string', data, false)).toBe(
				'plain string',
			);
			expect(expression.resolveSimpleParameterValue(123, data, false)).toBe(123);
			expect(expression.resolveSimpleParameterValue(true, data, false)).toBe(true);
		});
	});

	describe('$() node reference through expression engine', () => {
		const nodeTypes = Helpers.NodeTypes();

		function createTestWorkflow(connected: boolean) {
			return new Workflow({
				id: 'test-dollar-ref',
				name: 'Test',
				nodes: [
					{
						id: 'source-id',
						name: 'source',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'consumer-id',
						name: 'consumer',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [200, 0],
						parameters: {},
					},
				],
				connections: connected
					? { source: { main: [[{ node: 'consumer', type: 'main', index: 0 }]] } }
					: {},
				active: false,
				nodeTypes,
			});
		}

		const runExecutionData = createRunExecutionData({
			resultData: {
				runData: {
					source: [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: {
								main: [[{ json: { city: 'Prague' }, pairedItem: { item: 0 } }]],
							},
						},
					],
				},
			},
		});

		it("should resolve $('source').item.json.city", async () => {
			const testWorkflow = createTestWorkflow(true);

			await testWorkflow.expression.acquireIsolate();
			try {
				const result = testWorkflow.expression.getParameterValue(
					"={{ $('source').item.json.city }}",
					runExecutionData,
					0,
					0,
					'consumer',
					[{ json: { city: 'Prague' }, pairedItem: { item: 0 } }],
					'manual',
					{},
					{
						node: testWorkflow.getNode('consumer')!,
						data: {},
						source: {
							main: [{ previousNode: 'source', previousNodeOutput: 0, previousNodeRun: 0 }],
						},
					},
				);

				expect(result).toBe('Prague');
			} finally {
				await testWorkflow.expression.releaseIsolate();
			}
		});

		it('should throw ExpressionError when nodes are not connected', async () => {
			const testWorkflow = createTestWorkflow(false);

			await testWorkflow.expression.acquireIsolate();
			try {
				expect(() =>
					testWorkflow.expression.getParameterValue(
						"={{ $('source').item.json.city }}",
						runExecutionData,
						0,
						0,
						'consumer',
						[{ json: {} }],
						'manual',
						{},
					),
				).toThrow(ExpressionError);
			} finally {
				await testWorkflow.expression.releaseIsolate();
			}
		});

		it("should throw 'Missing item index' for $('source').itemMatching() (engine parity)", async () => {
			// Both engines surface the host's `ExpressionError("Missing item
			// index for .itemMatching()")`. The legacy engine throws directly
			// from `pairedItemMethod` in `WorkflowDataProxy`. The VM engine
			// sends the `getNodeItemMatching` typed-RPC with `itemIndex:
			// undefined`; the host's `pairedItemMethod` closure throws because
			// `property === PAIRED_ITEM_METHOD.ITEM_MATCHING`, and the bridge
			// round-trips that error through the sentinel back into the
			// isolate, where tournament's `E()` re-throws it.
			const testWorkflow = createTestWorkflow(true);

			await testWorkflow.expression.acquireIsolate();
			try {
				expect(() =>
					testWorkflow.expression.getParameterValue(
						"={{ $('source').itemMatching() }}",
						runExecutionData,
						0,
						0,
						'consumer',
						[{ json: { city: 'Prague' }, pairedItem: { item: 0 } }],
						'manual',
						{},
						{
							node: testWorkflow.getNode('consumer')!,
							data: {},
							source: {
								main: [{ previousNode: 'source', previousNodeOutput: 0, previousNodeRun: 0 }],
							},
						},
					),
				).toThrowError(/Missing item index for \.itemMatching\(\)/);
			} finally {
				await testWorkflow.expression.releaseIsolate();
			}
		});
	});

	describe('$getPairedItem through expression engine (engine parity)', () => {
		const nodeTypes = Helpers.NodeTypes();

		const workflow = new Workflow({
			id: 'test-get-paired-item',
			name: 'Test',
			nodes: [
				{
					id: 'source-id',
					name: 'source',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'consumer-id',
					name: 'consumer',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [200, 0],
					parameters: {},
				},
			],
			connections: { source: { main: [[{ node: 'consumer', type: 'main', index: 0 }]] } },
			active: false,
			nodeTypes,
		});

		const runExecutionData = createRunExecutionData({
			resultData: {
				runData: {
					source: [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: {
								main: [[{ json: { city: 'Prague' }, pairedItem: { item: 0 } }]],
							},
						},
					],
				},
			},
		});

		beforeAll(async () => {
			await workflow.expression.acquireIsolate();
		});
		afterAll(async () => {
			await workflow.expression.releaseIsolate();
		});

		const evaluate = (expr: string) =>
			workflow.expression.getParameterValue(
				expr,
				runExecutionData,
				0,
				0,
				'consumer',
				[{ json: { city: 'Prague' }, pairedItem: { item: 0 } }],
				'manual',
				{},
				{
					node: workflow.getNode('consumer')!,
					data: {},
					source: {
						main: [{ previousNode: 'source', previousNodeOutput: 0, previousNodeRun: 0 }],
					},
				},
			);

		it('resolves the upstream item via the ancestry chain (parity)', () => {
			// Build the `incomingSourceData` literal inside the expression so the
			// argument is constructed in-isolate under the VM engine. Both
			// engines walk back from `consumer` to `source` and return the
			// matching item.
			const expr =
				"={{ JSON.stringify($getPairedItem('source', { previousNode: 'source', previousNodeOutput: 0, previousNodeRun: 0 }, { item: 0 })) }}";
			expect(evaluate(expr)).toBe(
				JSON.stringify({ json: { city: 'Prague' }, pairedItem: { item: 0 } }),
			);
		});

		it('throws when `incomingSourceData` is null (parity)', () => {
			// Both engines surface the host's "paired item not found"
			// ExpressionError. The legacy engine throws directly from
			// `getPairedItem`. The VM engine sends the typed-RPC envelope with
			// `incomingSourceData: null`; the host throws and the sentinel
			// round-trips back into the isolate, where tournament's `E()`
			// re-throws it.
			const expr = "={{ $getPairedItem('source', null, { item: 0 }) }}";
			expect(() => evaluate(expr)).toThrow(ExpressionError);
		});
	});

	describe('$evaluateExpression through expression engine (engine parity)', () => {
		const nodeTypes = Helpers.NodeTypes();
		const workflow = new Workflow({
			id: 'test-evaluate',
			name: 'Test',
			nodes: [
				{
					id: 'node-id',
					name: 'node',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			active: false,
			nodeTypes,
		});

		beforeAll(async () => {
			await workflow.expression.acquireIsolate();
		});
		afterAll(async () => {
			await workflow.expression.releaseIsolate();
		});

		const evaluate = (expr: string, data: INodeExecutionData[], itemIndex = 0) =>
			workflow.expression.getParameterValue(expr, null, 0, itemIndex, 'node', data, 'manual', {});

		// The inner expression must be wrapped in `{{ ... }}` for the host to
		// evaluate it (without those, the host strips `=` and the rest is
		// treated as a literal string). Inside a parameter expression that
		// would create nested `{{...}}` and trip the outer parser, so the
		// inner braces are built via string concatenation.
		const buildInnerTemplate = (inner: string) => `'{' + '{ ${inner} }' + '}'`;

		it('resolves a nested $json reference (parity)', () => {
			expect(
				evaluate(`={{ $evaluateExpression(${buildInnerTemplate('$json.value')}) }}`, [
					{ json: { value: 42 } },
				]),
			).toBe(42);
		});

		it('forwards an itemIndex argument (parity)', () => {
			expect(
				evaluate(`={{ $evaluateExpression(${buildInnerTemplate('$json.value')}, 1) }}`, [
					{ json: { value: 'first' } },
					{ json: { value: 'second' } },
				]),
			).toBe('second');
		});

		it('resolves itemIndex 0 against the first item while on a later item (parity)', () => {
			expect(
				evaluate(
					`={{ $evaluateExpression(${buildInnerTemplate('$json.value')}, 0) }}`,
					[{ json: { value: 'first' } }, { json: { value: 'second' } }],
					1,
				),
			).toBe('first');
		});
	});

	// CAT-3267: `$jmespath($json, query)` returned null under the VM engine
	// because `$json` is an in-isolate lazy proxy that could not cross the
	// isolate bridge to the host-side `$jmespath` wrapper. The fix resolves
	// `$jmespath` / `$jmesPath` entirely in-isolate so the proxy never crosses
	// the bridge. Both engines must return the queried value.
	describe('$jmespath through expression engine (engine parity)', () => {
		const nodeTypes = Helpers.NodeTypes();
		const workflow = new Workflow({
			id: 'test-jmespath',
			name: 'Test',
			nodes: [
				{
					id: 'node-id',
					name: 'node',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			active: false,
			nodeTypes,
		});

		beforeAll(async () => {
			await workflow.expression.acquireIsolate();
		});
		afterAll(async () => {
			await workflow.expression.releaseIsolate();
		});

		const evaluate = (expr: string, data: INodeExecutionData[]) =>
			workflow.expression.getParameterValue(expr, null, 0, 0, 'node', data, 'manual', {});

		it('queries an in-isolate $json proxy (parity)', () => {
			expect(
				evaluate('={{ $jmespath($json, "users[*].name") }}', [
					{ json: { users: [{ name: 'a' }, { name: 'b' }] } },
				]),
			).toEqual(['a', 'b']);
		});

		it('queries via the $jmesPath alias (parity)', () => {
			expect(
				evaluate('={{ $jmesPath($json, "users[*].name") }}', [
					{ json: { users: [{ name: 'a' }, { name: 'b' }] } },
				]),
			).toEqual(['a', 'b']);
		});

		it('resolves a nested-object query (parity)', () => {
			expect(
				evaluate('={{ $jmespath($json, "user.address.city") }}', [
					{ json: { user: { address: { city: 'Berlin' } } } },
				]),
			).toBe('Berlin');
		});
	});

	describe('getParameterValue with IWorkflowDataProxyData', () => {
		it('should evaluate simple expression with provided IWorkflowDataProxyData', async () => {
			const nodeTypes = Helpers.NodeTypes();
			const workflow = new Workflow({
				id: 'test',
				name: 'Test',
				nodes: [
					{
						id: '1',
						name: 'TestNode',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				active: false,
				nodeTypes,
			});

			const dataProxy = new WorkflowDataProxy(
				workflow,
				null,
				0,
				0,
				'TestNode',
				[{ json: { text: 'hello' } }],
				{},
				'manual',
				{},
			);
			const data = dataProxy.getDataProxy();

			const timezone = workflow.settings?.timezone ?? 'UTC';
			const expression = new Expression(timezone);
			await expression.acquireIsolate();
			const result = expression.resolveSimpleParameterValue(
				'={{ $json.text.toUpperCase() }}',
				data,
				false,
			);
			await expression.releaseIsolate();

			expect(result).toBe('HELLO');
		});
	});
});
