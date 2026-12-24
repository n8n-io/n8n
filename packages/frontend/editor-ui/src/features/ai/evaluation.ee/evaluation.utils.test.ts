import { describe, it, expect } from 'vitest';
import {
	averageNormalizedScore,
	buildScoreShapedMetricGroups,
	computeDelta,
	computeDurationMs,
	countSettledRuns,
	extractAnswerText,
	formatDeltaPercent,
	formatDuration,
	formatMetricAverage,
	formatMetricDelta,
	formatMetricLabel,
	formatMetricPercent,
	formatMetricRawScore,
	formatMetricRawScoreSum,
	formatMetricValue,
	formatTokens,
	getDeltaTone,
	getMetricCategory,
	getMetricDescriptionKey,
	getUserDefinedMetricNames,
	normalizeMetricValue,
} from './evaluation.utils';

describe('utils', () => {
	describe('normalizeMetricValue', () => {
		it('returns numbers unchanged', () => {
			expect(normalizeMetricValue(0.42)).toBe(0.42);
		});
		it('returns undefined for undefined input', () => {
			expect(normalizeMetricValue(undefined)).toBeUndefined();
		});
		it('returns undefined for NaN', () => {
			expect(normalizeMetricValue(Number.NaN)).toBeUndefined();
		});
	});

	describe('computeDelta', () => {
		it('returns the signed difference when both values are present', () => {
			expect(computeDelta(0.9, 0.85)).toBeCloseTo(0.05);
			expect(computeDelta(0.4, 0.7)).toBeCloseTo(-0.3);
		});
		it('returns undefined when previous is missing', () => {
			expect(computeDelta(0.9, undefined)).toBeUndefined();
		});
		it('returns undefined when current is missing', () => {
			expect(computeDelta(undefined, 0.5)).toBeUndefined();
		});
	});

	describe('getDeltaTone', () => {
		it('returns positive for an increase', () => {
			expect(getDeltaTone(0.1)).toBe('positive');
		});
		it('returns negative for a decrease', () => {
			expect(getDeltaTone(-0.1)).toBe('negative');
		});
		it('returns default for zero or missing comparison', () => {
			expect(getDeltaTone(0)).toBe('default');
			expect(getDeltaTone(undefined)).toBe('default');
		});
	});

	describe('formatTokens', () => {
		it('renders with a t suffix and locale grouping', () => {
			expect(formatTokens(3912)).toBe('3,912t');
		});
		it('renders – when undefined', () => {
			expect(formatTokens(undefined)).toBe('–');
		});
	});

	describe('formatMetricPercent', () => {
		describe('without category (heuristic)', () => {
			it('rescales 0–1 values to percent', () => {
				expect(formatMetricPercent(0.94)).toBe('94%');
			});
			it('passes through values already above 1', () => {
				expect(formatMetricPercent(85)).toBe('85%');
			});
		});

		describe('aiBased (1–5 scale)', () => {
			it('renders a perfect 5 as 100%', () => {
				expect(formatMetricPercent(5, { category: 'aiBased' })).toBe('100%');
			});
			it('renders 4 as 80%', () => {
				expect(formatMetricPercent(4, { category: 'aiBased' })).toBe('80%');
			});
			it('renders 1 as 20%', () => {
				expect(formatMetricPercent(1, { category: 'aiBased' })).toBe('20%');
			});
		});

		describe('normalized categories (heuristic kept)', () => {
			it('rescales 0–1 stringSimilarity to percent', () => {
				expect(formatMetricPercent(0.74, { category: 'stringSimilarity' })).toBe('74%');
			});
			it('rescales custom 0–1 values to percent', () => {
				expect(formatMetricPercent(0.5, { category: 'custom' })).toBe('50%');
			});
		});

		describe('with a resolved scale (from the run config snapshot)', () => {
			it('renders a custom 1–5 judge metric as 100%, not its raw 5', () => {
				// The bug: a custom-named judge metric is category 'custom', so the
				// heuristic returned the raw "5%". The resolved scale corrects it.
				expect(
					formatMetricPercent(5, { key: 'Tone Match', category: 'custom', scale: 'oneToFive' }),
				).toBe('100%');
				expect(formatMetricPercent(4, { category: 'custom', scale: 'oneToFive' })).toBe('80%');
			});
			it('clamps boolean-scale values to a percent', () => {
				expect(formatMetricPercent(1, { scale: 'boolean' })).toBe('100%');
				expect(formatMetricPercent(0.75, { scale: 'boolean' })).toBe('75%');
			});
			it('passes unit-scale 0–1 values through', () => {
				expect(formatMetricPercent(0.9, { scale: 'unit' })).toBe('90%');
			});
			it('shows a dash when the value is out of range for the scale', () => {
				expect(formatMetricPercent(6, { scale: 'oneToFive' })).toBe('–');
			});
			it('lets the scale override the category heuristic', () => {
				// category 'aiBased' alone would divide by 5; the unit scale wins.
				expect(formatMetricPercent(0.9, { category: 'aiBased', scale: 'unit' })).toBe('90%');
			});
		});
	});

	describe('formatMetricValue', () => {
		it('renders out-of-range custom metrics as numbers instead of percentages', () => {
			expect(formatMetricValue(706, { category: 'custom' })).toBe('706');
			expect(formatMetricValue(1694, { category: 'custom' })).toBe('1,694');
			expect(formatMetricValue(1.47, { category: 'custom' })).toBe('1.47');
			expect(formatMetricValue(12_345_678, { category: 'custom' })).toBe('12,345,678');
		});

		it.each([
			[0, '0'],
			[1, '1'],
			[-0.5, '-0.5'],
			[0.004, '0.004'],
		])('renders an unscaled custom value of %s as %s', (value, expected) => {
			expect(formatMetricValue(value, { category: 'custom' })).toBe(expected);
		});

		it('renders a metric with no source or scale as a number', () => {
			expect(formatMetricValue(0.73, { key: 'metricFromDeletedNode' })).toBe('0.73');
		});

		it('keeps a built-in metric with no source as a percentage', () => {
			expect(formatMetricValue(0.73, { key: 'stringSimilarity' })).toBe('73%');
		});

		it('lets an explicit scale override the custom-metric heuristic', () => {
			expect(formatMetricValue(5, { category: 'custom', scale: 'oneToFive' })).toBe('100%');
		});
	});

	describe('formatMetricAverage', () => {
		it('returns the "X / 5" average form for AI-based metrics', () => {
			expect(formatMetricAverage(5, { category: 'aiBased' })).toBe('5 / 5');
			expect(formatMetricAverage(4.2, { category: 'aiBased' })).toBe('4.2 / 5');
			expect(formatMetricAverage(1, { category: 'aiBased' })).toBe('1 / 5');
		});
		it('returns the 0-1 average to two decimals for normalized metrics', () => {
			expect(formatMetricAverage(0.75, { category: 'categorization' })).toBe('0.75');
			expect(formatMetricAverage(1, { category: 'toolsUsed' })).toBe('1.00');
			expect(formatMetricAverage(0, { category: 'toolsUsed' })).toBe('0.00');
			expect(formatMetricAverage(0.5, { category: 'custom' })).toBe('0.50');
		});
		it('returns a dash for missing or NaN values', () => {
			expect(formatMetricAverage(undefined, { category: 'aiBased' })).toBe('–');
			expect(formatMetricAverage(NaN, { category: 'categorization' })).toBe('–');
		});
	});

	describe('formatMetricRawScore', () => {
		it('returns the integer x/5 form for AI-based metrics', () => {
			expect(formatMetricRawScore(5, { category: 'aiBased' })).toBe('5/5');
			expect(formatMetricRawScore(4, { category: 'aiBased' })).toBe('4/5');
			expect(formatMetricRawScore(1, { category: 'aiBased' })).toBe('1/5');
		});
		it('keeps one decimal for non-integer aiBased values', () => {
			expect(formatMetricRawScore(4.5, { category: 'aiBased' })).toBe('4.5/5');
		});
		it('returns empty for normalized 0-1 categories (hidden on per-row)', () => {
			expect(formatMetricRawScore(0.74, { category: 'stringSimilarity' })).toBe('');
			expect(formatMetricRawScore(0.5, { category: 'custom' })).toBe('');
			expect(formatMetricRawScore(1, { category: 'categorization' })).toBe('');
		});
		it('returns empty when no category is provided', () => {
			expect(formatMetricRawScore(0.94)).toBe('');
		});
		it('returns empty for missing or NaN', () => {
			expect(formatMetricRawScore(undefined, { category: 'aiBased' })).toBe('');
			expect(formatMetricRawScore(NaN, { category: 'aiBased' })).toBe('');
		});
		it('uses the resolved scale over the category for the x/5 form', () => {
			// custom category + oneToFive scale → shows "5/5" (heuristic would hide it).
			expect(formatMetricRawScore(5, { category: 'custom', scale: 'oneToFive' })).toBe('5/5');
			// unit scale on an aiBased category → not a /5 metric, so empty.
			expect(formatMetricRawScore(0.5, { category: 'aiBased', scale: 'unit' })).toBe('');
		});
	});

	describe('formatMetricRawScoreSum', () => {
		it('returns sum/total for AI-based metrics', () => {
			expect(formatMetricRawScoreSum([4, 5, 4], { category: 'aiBased' })).toBe('13/15');
			expect(formatMetricRawScoreSum([5], { category: 'aiBased' })).toBe('5/5');
		});
		it('keeps one decimal for non-integer aiBased totals', () => {
			expect(formatMetricRawScoreSum([4.5, 5], { category: 'aiBased' })).toBe('9.5/10');
		});
		it('drops missing/NaN values when computing the totals', () => {
			expect(formatMetricRawScoreSum([4, undefined, 5, NaN], { category: 'aiBased' })).toBe('9/10');
		});
		it('returns sum/n with two decimals for normalized categories', () => {
			expect(formatMetricRawScoreSum([0.5, 0.6], { category: 'custom' })).toBe('1.10/2');
			expect(formatMetricRawScoreSum([0.34, 0.25, 0.2], { category: 'stringSimilarity' })).toBe(
				'0.79/3',
			);
		});
		it('returns empty when there are no usable values', () => {
			expect(formatMetricRawScoreSum([], { category: 'aiBased' })).toBe('');
			expect(formatMetricRawScoreSum([undefined, NaN], { category: 'aiBased' })).toBe('');
		});
		it('uses the resolved scale over the category for the totals', () => {
			expect(formatMetricRawScoreSum([4, 5, 4], { category: 'custom', scale: 'oneToFive' })).toBe(
				'13/15',
			);
		});
	});

	describe('formatDeltaPercent', () => {
		describe('without category (heuristic)', () => {
			it('formats positive delta with a leading +', () => {
				expect(formatDeltaPercent(0.04)).toBe('+4%');
			});
			it('formats negative delta with a leading -', () => {
				expect(formatDeltaPercent(-0.28)).toBe('-28%');
			});
		});

		describe('aiBased deltas (1–5 scale)', () => {
			it('+1 (4→5) reads as +20%', () => {
				expect(formatDeltaPercent(1, { category: 'aiBased' })).toBe('+20%');
			});
			it('-2 (5→3) reads as -40%', () => {
				expect(formatDeltaPercent(-2, { category: 'aiBased' })).toBe('-40%');
			});
		});

		describe('with a resolved scale', () => {
			it('scales a 1–5 delta by the scale, not the category', () => {
				// custom category would treat +1 as +100%; the oneToFive scale → +20%.
				expect(formatDeltaPercent(1, { category: 'custom', scale: 'oneToFive' })).toBe('+20%');
			});
		});
	});

	describe('formatMetricDelta', () => {
		it('renders a raw custom-metric delta without a percent sign', () => {
			expect(formatMetricDelta(6, { category: 'custom' })).toBe('+6');
			expect(formatMetricDelta(-2.5, { category: 'custom' })).toBe('-2.5');
			expect(formatMetricDelta(0.004, { category: 'custom' })).toBe('+0.004');
			expect(formatMetricDelta(0, { category: 'custom' })).toBe('0');
		});

		it('omits the sign when a tiny custom-metric delta rounds to zero', () => {
			expect(formatMetricDelta(1e-8, { category: 'custom' })).toBe('0');
			expect(formatMetricDelta(-1e-8, { category: 'custom' })).toBe('0');
			expect(formatMetricDelta(4e-7, { category: 'custom' })).toBe('0');
			expect(formatMetricDelta(-4e-7, { category: 'custom' })).toBe('0');
			expect(formatMetricDelta(5e-7, { category: 'custom' })).toBe('+0.000001');
			expect(formatMetricDelta(-5e-7, { category: 'custom' })).toBe('-0.000001');
		});

		it('preserves percentage-point formatting for score deltas', () => {
			expect(formatMetricDelta(0.04, { key: 'stringSimilarity' })).toBe('+4%');
			expect(formatMetricDelta(1, { category: 'aiBased' })).toBe('+20%');
			expect(formatMetricDelta(0.001, { key: 'stringSimilarity' })).toBe('0%');
			expect(formatMetricDelta(-0.001, { key: 'stringSimilarity' })).toBe('0%');
		});
	});

	describe('getUserDefinedMetricNames', () => {
		it('excludes predefined token + execution-time keys', () => {
			const names = getUserDefinedMetricNames({
				accuracy: 0.9,
				totalTokens: 100,
				promptTokens: 50,
				completionTokens: 50,
				executionTime: 1000,
			});
			expect(names).toEqual(['accuracy']);
		});
	});

	describe('computeDurationMs', () => {
		it('returns the diff in milliseconds for valid timestamps', () => {
			expect(computeDurationMs('2023-10-01T10:00:00Z', '2023-10-01T10:00:01.243Z')).toBe(1243);
		});
		it('returns undefined when end is missing', () => {
			expect(computeDurationMs('2023-10-01T10:00:00Z', undefined)).toBeUndefined();
		});
	});

	describe('formatDuration', () => {
		it('renders sub-second durations as ms', () => {
			expect(formatDuration(243)).toBe('243ms');
			expect(formatDuration(999)).toBe('999ms');
		});
		it('renders 1s+ durations as seconds, dropping trailing .0', () => {
			expect(formatDuration(1000)).toBe('1s');
			expect(formatDuration(8000)).toBe('8s');
			expect(formatDuration(1243)).toBe('1.2s');
			expect(formatDuration(59500)).toBe('59.5s');
		});
		it('switches to minutes past 60s', () => {
			expect(formatDuration(60000)).toBe('1m');
			expect(formatDuration(90000)).toBe('1m 30s');
			expect(formatDuration(125000)).toBe('2m 5s');
		});
		it('promotes to minutes when sub-60s rounds up to exactly 60', () => {
			// 59.999s would otherwise render as "60s" — should be "1m" instead.
			expect(formatDuration(59999)).toBe('1m');
			expect(formatDuration(59950)).toBe('1m');
		});
		it('returns – for missing or invalid input', () => {
			expect(formatDuration(undefined)).toBe('–');
			expect(formatDuration(NaN)).toBe('–');
			expect(formatDuration(-100)).toBe('–');
		});
	});

	describe('formatMetricLabel', () => {
		it('Title-cases snake_case input', () => {
			expect(formatMetricLabel('count_accuracy')).toBe('Count Accuracy');
		});
		it('Title-cases camelCase input', () => {
			expect(formatMetricLabel('helpfulness')).toBe('Helpfulness');
			expect(formatMetricLabel('stringSimilarity')).toBe('String Similarity');
		});
	});

	describe('getMetricCategory', () => {
		it('collapses correctness and helpfulness into aiBased', () => {
			expect(getMetricCategory('correctness')).toBe('aiBased');
			expect(getMetricCategory('helpfulness')).toBe('aiBased');
		});
		it('returns the matching category for built-in heuristic metrics', () => {
			expect(getMetricCategory('stringSimilarity')).toBe('stringSimilarity');
			expect(getMetricCategory('categorization')).toBe('categorization');
			expect(getMetricCategory('toolsUsed')).toBe('toolsUsed');
		});
		it('falls back to custom for unknown values', () => {
			expect(getMetricCategory('customMetrics')).toBe('custom');
			expect(getMetricCategory(undefined)).toBe('custom');
			expect(getMetricCategory('madeUpType')).toBe('custom');
		});
	});

	describe('getMetricDescriptionKey', () => {
		it('returns an i18n key for each built-in metric', () => {
			expect(getMetricDescriptionKey('correctness')).toBe(
				'evaluation.metric.description.correctness',
			);
			expect(getMetricDescriptionKey('helpfulness')).toBe(
				'evaluation.metric.description.helpfulness',
			);
			expect(getMetricDescriptionKey('stringSimilarity')).toBe(
				'evaluation.metric.description.stringSimilarity',
			);
			expect(getMetricDescriptionKey('categorization')).toBe(
				'evaluation.metric.description.categorization',
			);
			expect(getMetricDescriptionKey('toolsUsed')).toBe('evaluation.metric.description.toolsUsed');
		});
		it('returns null for custom/unknown metrics', () => {
			expect(getMetricDescriptionKey('myCustomMetric')).toBeNull();
			expect(getMetricDescriptionKey(undefined)).toBeNull();
		});
	});

	describe('extractAnswerText', () => {
		it('returns null as empty string', () => {
			expect(extractAnswerText(null)).toBe('');
		});
		it('returns undefined as empty string', () => {
			expect(extractAnswerText(undefined)).toBe('');
		});
		it('converts a number primitive to a string', () => {
			expect(extractAnswerText(42)).toBe('42');
		});
		it('passes a string primitive through unchanged', () => {
			expect(extractAnswerText('hi')).toBe('hi');
		});
		it('extracts the output field when present', () => {
			expect(extractAnswerText({ output: 'Paris' })).toBe('Paris');
		});
		it('falls back to text when output is absent', () => {
			expect(extractAnswerText({ text: 'x' })).toBe('x');
		});
		it('falls back to response when output and text are absent', () => {
			expect(extractAnswerText({ response: 'y' })).toBe('y');
		});
		it('JSON.stringifies a preferred field that is itself an object', () => {
			expect(extractAnswerText({ output: { a: 1 } })).toBe('{"a":1}');
		});
		it('uses the single key value when no preferred field exists', () => {
			expect(extractAnswerText({ answer: 'z' })).toBe('z');
		});
		it('JSON.stringifies the whole object for multi-key non-preferred objects', () => {
			expect(extractAnswerText({ a: 1, b: 2 })).toBe(JSON.stringify({ a: 1, b: 2 }));
		});
		it('JSON.stringifies a single-key value that is itself an object', () => {
			expect(extractAnswerText({ nested: { x: 1 } })).toBe('{"x":1}');
		});
	});

	describe('buildScoreShapedMetricGroups', () => {
		it('keeps a custom-named 1–5 metric when a scale map marks it oneToFive', () => {
			// Without the scale map, a value of 5 on a metric not named
			// correctness/helpfulness falls to the unit branch → 5 ∉ [0,1] → dropped,
			// so the metric never appears. The scale map fixes that.
			const runs = [
				{ metrics: { 'Markdown Formatting': 5 } },
				{ metrics: { 'Markdown Formatting': 4 } },
			];

			const withoutScale = buildScoreShapedMetricGroups(runs);
			expect(withoutScale).toEqual([]);

			const withScale = buildScoreShapedMetricGroups(runs, { 'Markdown Formatting': 'oneToFive' });
			expect(withScale).toEqual([{ key: 'Markdown Formatting', values: [1, 0.8] }]);
		});

		it('normalizes boolean-scale metrics and excludes reserved operational metrics', () => {
			const runs = [
				{ metrics: { 'Passes Schema': 1, totalTokens: 1200 } },
				{ metrics: { 'Passes Schema': 0, totalTokens: 900 } },
			];

			const groups = buildScoreShapedMetricGroups(runs, { 'Passes Schema': 'boolean' });

			expect(groups).toEqual([{ key: 'Passes Schema', values: [1, 0] }]);
		});

		it('falls back to name-based scaling when no map is provided', () => {
			const runs = [{ metrics: { correctness: 5, accuracy: 0.9 } }];

			const groups = buildScoreShapedMetricGroups(runs);

			expect(groups).toEqual([
				{ key: 'correctness', values: [1] },
				{ key: 'accuracy', values: [0.9] },
			]);
		});

		it('normalizes each run on its own metricScales', () => {
			// Same metric name, different per-run scale (e.g. its type changed between
			// runs): each run must normalize on its own snapshot scale.
			const runs = [
				{ metrics: { Quality: 5 }, metricScales: { Quality: 'oneToFive' as const } },
				{ metrics: { Quality: 0.8 }, metricScales: { Quality: 'unit' as const } },
			];

			expect(buildScoreShapedMetricGroups(runs)).toEqual([{ key: 'Quality', values: [1, 0.8] }]);
		});

		it("prefers a run's own scale over the default map", () => {
			const runs = [
				{ metrics: { Quality: 5 }, metricScales: { Quality: 'oneToFive' as const } },
				{ metrics: { Quality: 5 }, metricScales: { Quality: 'oneToFive' as const } },
			];

			// The default map says unit (which would drop 5 as > 1), but each run's own
			// oneToFive wins.
			expect(buildScoreShapedMetricGroups(runs, { Quality: 'unit' })).toEqual([
				{ key: 'Quality', values: [1, 1] },
			]);
		});
	});

	describe('averageNormalizedScore', () => {
		it('averages using the per-metric scale map', () => {
			// 5/5 (oneToFive) = 1 and 0.75 (boolean) → mean 0.875.
			expect(
				averageNormalizedScore(
					{ 'Markdown Formatting': 5, 'Passes Schema': 0.75 },
					{ 'Markdown Formatting': 'oneToFive', 'Passes Schema': 'boolean' },
				),
			).toBeCloseTo(0.875);
		});

		it('drops a custom 1–5 metric without a scale map (name-based fallback)', () => {
			// 5 is out of [0,1] on the unit fallback → no qualifying score → null.
			expect(averageNormalizedScore({ 'Markdown Formatting': 5 })).toBeNull();
		});

		it('preserves name-based behavior for preset judge metrics', () => {
			expect(averageNormalizedScore({ correctness: 4 })).toBeCloseTo(0.8);
		});
	});

	describe('countSettledRuns', () => {
		it('counts only runs that have left the queued/executing states', () => {
			expect(
				countSettledRuns([
					{ status: 'completed' },
					{ status: 'error' },
					{ status: 'cancelled' },
					{ status: 'running' },
					{ status: 'new' },
				]),
			).toBe(3);
		});

		it('returns 0 while every run is still in flight', () => {
			expect(countSettledRuns([{ status: 'new' }, { status: 'running' }])).toBe(0);
		});

		it('returns 0 for an empty run set', () => {
			expect(countSettledRuns([])).toBe(0);
		});
	});
});
