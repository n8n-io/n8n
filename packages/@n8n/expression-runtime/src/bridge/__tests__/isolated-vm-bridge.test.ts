import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { IsolatedVmBridge } from '../isolated-vm-bridge';
import type { Logger } from '../../types';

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
