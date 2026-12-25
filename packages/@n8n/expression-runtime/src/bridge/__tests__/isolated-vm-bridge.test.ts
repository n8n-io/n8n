import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { IsolatedVmBridge } from '../isolated-vm-bridge';
import type { Logger } from '../../types';

type Isolate = IsolatedVmBridge['isolate'];

/**
 * isolated-vm's native Isolate is frozen, so vi.spyOn cannot patch it. Swap
 * the bridge's isolate for a Proxy that records calls to one method and
 * forwards everything else to the real isolate.
 */
function spyOnIsolate<M extends 'compileScript' | 'compileScriptSync'>(
	bridge: IsolatedVmBridge,
	method: M,
) {
	const isolate = bridge['isolate'];
	const spy = vi.fn((...args: unknown[]) => Reflect.apply(isolate[method], isolate, args));
	bridge['isolate'] = new Proxy(isolate, {
		get(target, key) {
			if (key === method) return spy;
			// Native getters such as isDisposed reject a Proxy receiver.
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
	return spy;
}

describe('IsolatedVmBridge', () => {
	describe('logger integration', () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should use logger instead of console.log', async () => {
			const consoleSpy = vi.spyOn(console, 'log');
			const logger: Logger = {
				error: vi.fn(),
				warn: vi.fn(),
				info: vi.fn(),
				debug: vi.fn(),
			};

			const bridge = new IsolatedVmBridge({ logger });
			await bridge.initialize();
			await bridge.dispose();

			expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('[IsolatedVmBridge]'));
			expect(consoleSpy).not.toHaveBeenCalled();
		});
	});

	describe('compile cache', () => {
		// The cached data lives in module state. Re-import the bridge per test so
		// each one starts with an empty cache and the produce path is exercised.
		let Bridge: typeof IsolatedVmBridge;
		beforeEach(async () => {
			vi.resetModules();
			({ IsolatedVmBridge: Bridge } = await import('../isolated-vm-bridge'));
		});

		it('produces cached data on the first compile and consumes it on the next', async () => {
			const first = new Bridge({ compileCache: true });
			const firstCompile = spyOnIsolate(first, 'compileScript');
			await first.initialize();
			expect(firstCompile).toHaveBeenCalledWith(expect.any(String), { produceCachedData: true });
			expect(first.execute('return typeof DateTime !== "undefined" && 40 + 2', {})).toBe(42);
			await first.dispose();

			const second = new Bridge({ compileCache: true });
			const secondCompile = spyOnIsolate(second, 'compileScript');
			await second.initialize();
			expect(secondCompile).toHaveBeenCalledWith(expect.any(String), {
				cachedData: expect.anything(),
			});
			expect(second.execute('return typeof DateTime !== "undefined" && 40 + 2', {})).toBe(42);
			await second.dispose();
		});

		it('initializes synchronously with compileCache on and an empty cache', () => {
			const bridge = new Bridge({ compileCache: true });
			const compile = spyOnIsolate(bridge, 'compileScriptSync');
			bridge.initializeSync!();
			// Proves the module reset: a populated cache would pass cachedData here.
			expect(compile).toHaveBeenCalledWith(expect.any(String), { produceCachedData: true });
			const result = bridge.execute('return typeof extend === "function"', {});
			expect(result).toBe(true);
			void bridge.dispose();
		});
	});

	describe('workflow data', () => {
		let bridge: IsolatedVmBridge;

		beforeEach(async () => {
			bridge = new IsolatedVmBridge();
			await bridge.initialize();
		});

		afterEach(async () => {
			await bridge.dispose();
		});

		it('should free the data of a finished call after the bridge is disposed', async () => {
			setFlagsFromString('--expose_gc');
			const gc = runInNewContext('gc') as unknown as () => void;

			let data: { $json: { value: number } } | undefined = { $json: { value: 42 } };
			const dataRef = new WeakRef(data);
			expect(bridge.execute('return this.$json.value', data)).toBe(42);
			await bridge.dispose();
			data = undefined;

			// A WeakRef keeps its target alive until the current job ends.
			await new Promise((resolve) => setTimeout(resolve, 10));
			gc();

			expect(dataRef.deref()).toBeUndefined();
		});

		it('should free the data of a call whose callbacks fail to build', async () => {
			setFlagsFromString('--expose_gc');
			const gc = runInNewContext('gc') as unknown as () => void;

			vi.spyOn(
				bridge as unknown as { createGetArrayElementRef: () => unknown },
				'createGetArrayElementRef',
			).mockImplementation(() => {
				throw new Error('Callback failed');
			});
			let data: { $json: { value: number } } | undefined = { $json: { value: 42 } };
			const dataRef = new WeakRef(data);
			expect(() => bridge.execute('return 1', data!)).toThrow('Callback failed');
			data = undefined;

			// A WeakRef keeps its target alive until the current job ends.
			await new Promise((resolve) => setTimeout(resolve, 10));
			gc();

			expect(dataRef.deref()).toBeUndefined();
		});

		it('should return an error from a callback that runs after its call failed', () => {
			expect(() =>
				bridge.execute('globalThis.__getValueAtPath = $0; throw new Error("boom")', {
					$json: { value: 42 },
				}),
			).toThrow('boom');

			expect(
				bridge.execute('return globalThis.__getValueAtPath(["$json", "value"])', {}),
			).toMatchObject({
				__isError: true,
				message: 'Host callback called after its expression finished',
			});
		});
	});

	describe('result transfer', () => {
		it('should return objects and errors after an array iterator replacement', async () => {
			const bridge = new IsolatedVmBridge();
			await bridge.initialize();
			try {
				const result = bridge.execute(
					`
						const error = new TypeError("bad");
						error.code = 5;
						const result = { plain: { a: 1, b: [1, 2] }, error };
						Array.prototype[Symbol.iterator] = function () {
							return { next: () => ({ done: true }) };
						};
						return result;
					`,
					{},
				) as { plain: unknown; error: Error & { code?: number } };

				expect(result.plain).toEqual({ a: 1, b: [1, 2] });
				expect(result.error).toBeInstanceOf(TypeError);
				expect(result.error.message).toBe('bad');
				expect(result.error.code).toBe(5);
			} finally {
				await bridge.dispose();
			}
		});
	});

	describe('binary views in host data', () => {
		let bridge: IsolatedVmBridge;

		beforeEach(async () => {
			bridge = new IsolatedVmBridge();
			await bridge.initialize();
		});

		afterEach(async () => {
			await bridge.dispose();
		});

		class Holder {
			constructor(readonly view: Uint8Array) {}
		}

		/** The byte 4 of a buffer that holds the bytes 0 to 15. */
		const oneByteOfSixteen = () =>
			new Uint8Array(Uint8Array.from({ length: 16 }, (_, index) => index).buffer, 4, 1);

		/** An Error with a stack that is not built yet does not go across. */
		const errorWithCause = (cause: unknown) =>
			Object.assign(new Error('x', { cause }), { stack: 'stack' });

		const READ_VIEW = 'return [view[0], view.byteOffset, view.buffer.byteLength];';

		const sourceNodeWith = (held: unknown) => ({
			$: () => ({ first: () => ({ json: { held } }) }),
		});

		it.each<[string, (view: Uint8Array) => unknown, string]>([
			['a plain object', (view) => ({ view }), 'held.view'],
			['an array', (view) => [view], 'held[0]'],
			['a Map', (view) => new Map([['key', view]]), "held.get('key')"],
			['a Set', (view) => new Set([view]), 'Array.from(held)[0]'],
			['a class instance', (view) => new Holder(view), 'held.view'],
			['a field of an Error', (view) => Object.assign(new Error('x'), { view }), 'held.view'],
			[
				'the cause of an Error in a Map',
				(view) => new Map([['key', errorWithCause(view)]]),
				"held.get('key').cause",
			],
		])('gives a node reference only the bytes of a view in %s', (_case, hold, read) => {
			const result = bridge.execute(
				`const held = this.$('Source').first().json.held; const view = ${read}; ${READ_VIEW}`,
				sourceNodeWith(hold(oneByteOfSixteen())),
			);

			expect(result).toEqual([4, 0, 1]);
		});

		it.each<[string, ArrayBufferView, string, unknown[]]>([
			[
				'a Float64Array',
				new Float64Array(Float64Array.of(1.5, 2.5, 3.5).buffer, 8, 1),
				'view[0]',
				['[object Float64Array]', 2.5, 8],
			],
			[
				'a DataView',
				new DataView(Uint8Array.of(1, 2, 3, 4).buffer, 1, 2),
				'view.getUint8(1)',
				['[object DataView]', 3, 2],
			],
			['a small Buffer', Buffer.from('A'), 'view[0]', ['[object Uint8Array]', 65, 1]],
		])('keeps the type and the value of %s', (_case, held, read, expected) => {
			const result = bridge.execute(
				`const view = this.$('Source').first().json.held;
				return [Object.prototype.toString.call(view), ${read}, view.buffer.byteLength];`,
				sourceNodeWith(held),
			);

			expect(result).toEqual(expected);
		});

		it.each<[string, (held: object) => object]>([
			['without a view', (held) => held],
			['with a view', (held) => Object.assign(held, { view: oneByteOfSixteen() })],
		])('refuses a node reference to an object with a getter %s', (_case, withView) => {
			const held = withView(
				Object.defineProperty({}, 'field', { get: () => 'value', enumerable: true }),
			);

			expect(() =>
				bridge.execute("return this.$('Source').first().json.held.field;", sourceNodeWith(held)),
			).toThrow();
		});

		it('gives a lazy read only the bytes of a view in an Error', () => {
			const error = Object.assign(new Error('x'), { view: oneByteOfSixteen() });

			const inObject = bridge.execute(`const view = this.$json.error.view; ${READ_VIEW}`, {
				$json: { error },
			});
			const inArray = bridge.execute(`const view = this.$json.errors[0].view; ${READ_VIEW}`, {
				$json: { errors: [error] },
			});

			expect(inObject).toEqual([4, 0, 1]);
			expect(inArray).toEqual([4, 0, 1]);
		});

		it('gives a caught host error only the bytes of a view that it holds', () => {
			const result = bridge.execute(
				`try {
					this.$('Source').first();
				} catch (error) {
					const view = error.extra.view;
					${READ_VIEW}
				}`,
				{
					$: () => ({
						first: () => {
							throw Object.assign(new Error('x'), { view: oneByteOfSixteen() });
						},
					}),
				},
			);

			expect(result).toEqual([4, 0, 1]);
		});
	});
});
