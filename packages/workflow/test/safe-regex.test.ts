import * as vm from 'node:vm';
import { describe, expect, it } from 'vitest';

import { parseRegexLiteral, resetSafeRegexEngine, safeRegex, setSafeRegexEngine } from '../src';

describe('safeRegex', () => {
	afterEach(() => {
		resetSafeRegexEngine();
	});

	it('parses slash-delimited regex literals', () => {
		expect(parseRegexLiteral('/foo/gi')).toEqual({ source: 'foo', flags: 'gi' });
		expect(parseRegexLiteral('foo')).toEqual({ source: 'foo', flags: '' });
	});

	it('accepts the d and v flags', () => {
		// `d` (hasIndices, ES2022) and `v` (unicodeSets, ES2024) are valid on
		// the Node range this package supports. Left out of the allowlist,
		// the whole literal is treated as the pattern source instead.
		expect(parseRegexLiteral('/foo/d')).toEqual({ source: 'foo', flags: 'd' });
		expect(parseRegexLiteral('/foo/v')).toEqual({ source: 'foo', flags: 'v' });
		expect(parseRegexLiteral('/foo/gidv')).toEqual({ source: 'foo', flags: 'gidv' });
		expect(parseRegexLiteral('/foo/v', true)).toEqual({ source: 'foo', flags: 'vi' });
	});

	it('delegates operations to the configured engine', () => {
		setSafeRegexEngine({
			exec: vi.fn(() => ['match'] as unknown as RegExpExecArray),
			test: vi.fn(() => true),
			replace: vi.fn(() => 'replaced'),
			matchAll: vi.fn(() => [['match'] as unknown as RegExpMatchArray]),
			split: vi.fn(() => ['a', 'b']),
		});

		expect(safeRegex.exec('source', 'input')).toEqual(['match']);
		expect(safeRegex.test('source', 'input')).toBe(true);
		expect(safeRegex.replace('source', 'input', 'g', 'replacement')).toBe('replaced');
		expect(safeRegex.matchAll('source', 'input')).toEqual([['match']]);
		expect(safeRegex.split('source', 'input')).toEqual(['a', 'b']);
	});

	it('throws a warning-level operational error when a regex test times out', () => {
		expect(() => safeRegex.test('(a+)+$', `${'a'.repeat(30)}b`)).toThrow(
			expect.objectContaining({
				name: 'OperationalError',
				message: 'Regular expression execution timed out',
				level: 'warning',
			}),
		);
	});

	it('rethrows errors that are not timeouts', () => {
		expect(() => safeRegex.test('[', 'a')).toThrow(/Invalid regular expression/);
	});

	describe('when the vm timeout fires', () => {
		/**
		 * Builds the default engine on a vm where `timesOut(run)` decides which script runs time out.
		 * CPU reads alternate between a baseline and baseline + `cpuMs`, so each call's first run must time out.
		 */
		function engineWithTimeouts({
			timesOut,
			cpuMs,
		}: { timesOut: (run: number) => boolean; cpuMs: number }) {
			const timeouts: number[] = [];

			class Script extends vm.Script {
				override runInContext(context: vm.Context, options: { timeout: number }) {
					if (timesOut(timeouts.push(options.timeout) - 1)) {
						throw Object.assign(new Error('Script execution timed out'), {
							code: 'ERR_SCRIPT_EXECUTION_TIMEOUT',
						});
					}
					return super.runInContext(context, options);
				}
			}

			vi.spyOn(process, 'getBuiltinModule').mockReturnValue({ ...vm, Script } as never);
			let reads = 0;
			// @types/node 20 lacks `process.threadCpuUsage`
			const processWithThreadCpu = process as unknown as {
				threadCpuUsage: () => { user: number; system: number };
			};
			vi.spyOn(processWithThreadCpu, 'threadCpuUsage').mockImplementation(() => ({
				// Cumulative thread CPU time is never 0 in production
				user: 10_000_000 + (reads++ % 2 === 0 ? 0 : cpuMs * 1000),
				system: 0,
			}));
			resetSafeRegexEngine();

			return timeouts;
		}

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('retries with the rest of the budget when the thread used little CPU time', () => {
			const timeouts = engineWithTimeouts({ timesOut: (run) => run === 0, cpuMs: 1.5 });

			expect(safeRegex.test('(^o1([-\\d]+)?$)|(^o[3-9].*)|(^gpt-5.*)', 'gpt-5.4')).toBe(true);
			expect(timeouts).toEqual([250, 248]);
		});

		it('returns the same results as without a retry for every operation', () => {
			engineWithTimeouts({ timesOut: (run) => run % 2 === 0, cpuMs: 0 });

			expect(safeRegex.exec('b(c)', 'abc')?.[1]).toBe('c');
			expect(safeRegex.test('b', 'abc')).toBe(true);
			expect(safeRegex.replace('b', 'abcb', 'g', 'x')).toBe('axcx');
			expect(safeRegex.matchAll('\\d', 'a1b2').map((match) => match[0])).toEqual(['1', '2']);
			expect(safeRegex.split(',', 'a,b')).toEqual(['a', 'b']);
		});

		it('does not retry when the regex itself used the budget', () => {
			const timeouts = engineWithTimeouts({ timesOut: (run) => run === 0, cpuMs: 200 });

			expect(() => safeRegex.test('b', 'abc')).toThrow('Regular expression execution timed out');
			expect(timeouts).toEqual([250]);
		});

		it('does not retry when the thread CPU time went backwards', () => {
			const timeouts = engineWithTimeouts({ timesOut: (run) => run === 0, cpuMs: -86_400_000 });

			expect(() => safeRegex.test('b', 'abc')).toThrow('Regular expression execution timed out');
			expect(timeouts).toEqual([250]);
		});

		it('throws when the retry also times out', () => {
			const timeouts = engineWithTimeouts({ timesOut: () => true, cpuMs: 81 });

			expect(() => safeRegex.test('b', 'abc')).toThrow('Regular expression execution timed out');
			expect(timeouts).toEqual([250, 169]);
		});
	});
});
