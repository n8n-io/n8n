import { describe, expect, it } from 'vitest';
import { elapsedSec } from '@/features/ai/shared/elapsedSec';
import { splitSettledTurn, type AiTurnPartRole } from './splitSettledTurn';

/** A part is named by its role and a number, for example `work1`. */
function roleOf(part: string): AiTurnPartRole {
	return part.replace(/\d+$/, '') as AiTurnPartRole;
}

function split(parts: string[]) {
	return splitSettledTurn(parts, roleOf).map(({ kind, parts: sectionParts }) => [
		kind,
		sectionParts.join(' '),
	]);
}

describe('splitSettledTurn', () => {
	it('collapses the work and the narration, and keeps the response', () => {
		expect(split(['work1', 'text1', 'work2', 'work3', 'text2'])).toEqual([
			['work', 'work1 text1 work2 work3'],
			['shown', 'text2'],
		]);
	});

	it('collapses text that comes before the first work part', () => {
		expect(split(['text1', 'work1', 'text2'])).toEqual([
			['work', 'text1 work1'],
			['shown', 'text2'],
		]);
	});

	it('collapses the work before each stop and keeps the text before the stop', () => {
		expect(split(['work1', 'text1', 'stop1', 'work2', 'stop2', 'text2'])).toEqual([
			['work', 'work1'],
			['shown', 'text1 stop1'],
			['work', 'work2'],
			['shown', 'stop2 text2'],
		]);
	});

	it('keeps a turn without work as it is', () => {
		expect(split(['text1'])).toEqual([['shown', 'text1']]);
	});

	it('collapses a turn that ends with work', () => {
		expect(split(['work1', 'work2'])).toEqual([['work', 'work1 work2']]);
	});

	it('gives each section its indexes in the turn', () => {
		expect(
			splitSettledTurn(['work1', 'stop1', 'text1'], roleOf).map(({ start, end }) => [start, end]),
		).toEqual([
			[0, 1],
			[1, 3],
		]);
	});
});

describe('elapsedSec', () => {
	it('rounds to whole seconds, at least 1', () => {
		expect(elapsedSec(1_000, 73_400)).toBe(72);
		expect(elapsedSec(1_000, 1_200)).toBe(1);
	});

	it('is undefined without both times or when the end is before the start', () => {
		expect(elapsedSec(undefined, 5_000)).toBeUndefined();
		expect(elapsedSec(5_000, 1_000)).toBeUndefined();
	});
});
