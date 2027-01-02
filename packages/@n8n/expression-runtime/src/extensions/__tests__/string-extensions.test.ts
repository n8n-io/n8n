import { describe, it, expect } from 'vitest';
import { stringExtensions } from '../string-extensions';

const toSentenceCase = stringExtensions.functions.toSentenceCase as (value: string) => string;

const toFloat = stringExtensions.functions.toFloat as (value: string) => number;

const removeTags = stringExtensions.functions.removeTags as (value: string) => string;

const removeMarkdown = stringExtensions.functions.removeMarkdown as (value: string) => string;

describe('toSentenceCase', () => {
	it.each([
		[
			'i am a test! i have multiple types of Punctuation. or do i?',
			'I am a test! I have multiple types of punctuation. Or do i?',
		],
		['i am a test!', 'I am a test!'],
		['i am a test', 'I am a test'],
		['quick! brown FOX', 'Quick! Brown fox'],
	])('should sentence-case %s', (input, expected) => {
		expect(toSentenceCase(input)).toBe(expected);
	});

	it.each([
		['hello world. 123', 'Hello world. 123'],
		['end with punc. 42!', 'End with punc. 42!'],
		['growth is high. 50%', 'Growth is high. 50%'],
	])('should preserve trailing letter-less text in %s', (input, expected) => {
		expect(toSentenceCase(input)).toBe(expected);
	});

	it.each([
		['42', '42'],
		['', ''],
	])('should return letter-free input %p unchanged', (input, expected) => {
		expect(toSentenceCase(input)).toBe(expected);
	});
});

describe('toFloat', () => {
	it.each([
		['R$5.50', 5.5],
		['$5.50', 5.5],
		['5.50 €', 5.5],
	])('should strip the currency symbol from %s', (input, expected) => {
		expect(toFloat(input)).toBe(expected);
	});

	it('should not accept a symbol that is not in the list', () => {
		expect(() => toFloat('Rb5')).toThrow();
	});
});

describe('removeTags', () => {
	it.each([
		['<b>bold</b>, <a>link</a>', 'bold, link'],
		['<p class="x">Hi</p><br/>there', 'Hithere'],
		['<!-- note -->text', 'text'],
		['<?xml version="1.0"?><a>x</a>', 'x'],
		['<élan>x</élan>', 'x'],
		['<_id>idhere</_id>', 'idhere'],
		['<:x>y</:x>', 'y'],
		['<ns:tag>y</ns:tag>', 'y'],
		['trailing <b', 'trailing '],
	])('should remove the tags from %s', (input, expected) => {
		expect(removeTags(input)).toBe(expected);
	});

	it.each([
		['price < 100 USD', 'price  100 USD'],
		['a<2 and b>1', 'a2 and b>1'],
		['x <= y', 'x = y'],
		['I <3 you', 'I 3 you'],
		['a < b and c > d', 'a  b and c > d'],
		['<< 3', ' 3'],
		['<>', '>'],
		['<%= name %>', '%= name %>'],
		['price <€50 today', 'price €50 today'],
		['<b>bold</b> < 100', 'bold  100'],
	])('should keep the text after a less-than sign in %s', (input, expected) => {
		expect(removeTags(input)).toBe(expected);
	});

	it.each([
		['<<b>script>alert(1)<</b>/script>', 'script>alert(1)/script>'],
		['<<img>img src=x onerror=alert(1)>', 'img src=x onerror=alert(1)>'],
	])('should not leave a tag in the output of %s', (input, expected) => {
		expect(removeTags(input)).toBe(expected);
	});

	it('should not form a tag when two outputs are joined', () => {
		const joined = removeTags('+49 <') + removeTags('a href=https://example.com>Call');
		expect(joined).toBe('+49 a href=https://example.com>Call');
	});

	it('should handle a long run of less-than signs in linear time', () => {
		const input = '<'.repeat(100_000) + ' ';
		const start = performance.now();
		expect(removeTags(input)).toBe(' ');
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

describe('removeMarkdown', () => {
	it.each([
		['keep > in a comparison', 'if 5 > 3 then ok', 'if 5 > 3 then ok'],
		['keep > in inline code', 'use `a -> b`', 'use a -> b'],
		['remove only the marker of a blockquote', '> total > 10', ' total > 10'],
		['remove the markers of a nested blockquote', 'intro\n> > nested', 'intro\n  nested'],
	])('should %s', (_, input, expected) => {
		expect(removeMarkdown(input)).toBe(expected);
	});
});
