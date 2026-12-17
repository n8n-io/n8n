import { Settings } from 'luxon';
import type { DateTime } from 'luxon';
import { describe, it, expect, afterEach } from 'vitest';
import { stringExtensions } from '../string-extensions';

const toSentenceCase = stringExtensions.functions.toSentenceCase as (value: string) => string;

const toFloat = stringExtensions.functions.toFloat as (value: string) => number;

const removeTags = stringExtensions.functions.removeTags as (value: string) => string;

const toDateTime = stringExtensions.functions.toDateTime as (value: string) => DateTime;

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

describe('toDateTime', () => {
	afterEach(() => {
		Settings.defaultZone = 'system';
	});

	it.each([
		['03/07/2024', '2024-03-07T00:00:00.000+14:00'],
		['March 7, 2024', '2024-03-07T00:00:00.000+14:00'],
		['3/7/2024 10:30 PM', '2024-03-07T22:30:00.000+14:00'],
	])('should read %s in the workflow timezone, not in the server timezone', (value, expected) => {
		Settings.defaultZone = 'Pacific/Kiritimati';

		expect(toDateTime(value).toISO()).toBe(expected);
	});

	it.each([
		[
			'Thu Mar 07 2024 10:00:00 GMT+0100 (Central European Standard Time)',
			'2024-03-07T23:00:00.000+14:00',
		],
		['Mar 7 2024 10:00 EST', '2024-03-08T05:00:00.000+14:00'],
		['2024/03/07 10:00 -05:00', '2024-03-08T05:00:00.000+14:00'],
		['2024/03/07 10:00Z', '2024-03-08T00:00:00.000+14:00'],
	])('should keep the timezone that is written in %s', (value, expected) => {
		Settings.defaultZone = 'Pacific/Kiritimati';

		expect(toDateTime(value).toISO()).toBe(expected);
	});
});
