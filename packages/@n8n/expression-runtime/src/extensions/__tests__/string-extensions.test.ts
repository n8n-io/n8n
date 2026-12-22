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
		['keeps an underscore inside a word', 'Set my_file_name', 'Set my_file_name'],
		['keeps a link', 'https://example.com/a_b_c/d_e_f', 'https://example.com/a_b_c/d_e_f'],
		['keeps # inside a heading', '# C# guide\n## Issue #12', 'C# guide\nIssue #12'],
		['removes the # after a heading', '## Title ##\ntext', 'Title\ntext'],
		['removes list numbers with two digits', '9. nine\n10. ten', 'nine\nten'],
		['keeps a number on its own line', 'The answer is:\n42.\nDone', 'The answer is:\n42.\nDone'],
		['keeps a year', 'It started in\n2010. Since then', 'It started in\n2010. Since then'],
		['keeps an underscore in other scripts', 'की_फ़ाइल_का', 'की_फ़ाइल_का'],
		['removes _italic_ and __bold__', '_one_ and __two__, _my_file_', 'one and two, my_file'],
		['removes *italic* and **bold**', '*one* and **two**', 'one and two'],
	])('%s', (_, input, expected) => {
		expect(removeMarkdown(input)).toBe(expected);
	});

	it('should handle many underscores on one line in linear time', () => {
		const input = '{"_id":"5f","a_b":1},'.repeat(20_000);
		const start = performance.now();
		expect(removeMarkdown(input)).toBe(input);
		expect(performance.now() - start).toBeLessThan(1000);
	});
});
