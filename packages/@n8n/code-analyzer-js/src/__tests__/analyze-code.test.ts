import { analyzeCode } from '../index';

describe('analyzeCode', () => {
	it.each([
		'const lookup = $; return lookup(name).all()',
		'return globalThis[key]',
		'return this[key]',
		"return $('A')['it' + 'em']",
		'return $evaluateExpression(expr)',
		'return $binary',
		'return $items(null)',
		'return $input.params',
		'return $parameter.name',
	])('reports indirect data access in %s', (code) => {
		expect(analyzeCode(code).fallbackReason).toBe('indirect');
	});
});
