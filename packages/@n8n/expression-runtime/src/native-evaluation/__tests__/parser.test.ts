import { isNativelyEvaluable } from '..';

describe('native evaluation parser - root proxy extension calls', () => {
	it.each([
		// Direct root and logical/conditional wrappers
		'{{ $json.toJsonString() }}',
		'{{ $vars.isEmpty() }}',
		'{{ ($json.missing || $parameter).toJsonString() }}',
		'{{ ($json.active ? $json : $vars).toJsonString() }}',
		// Iterator + member index
		'{{ [1].map(x => $json)[0].toJsonString() }}',
		'{{ [1].map(x => $parameter)[0].hasField("nope") }}',
		'{{ [1].map(x => $vars)[0].isEmpty() }}',
		'{{ [1].map(x => x ? $json : $json.item)[0].toJsonString() }}',
		// Iterator + array methods / chained iterators
		'{{ [1].map(x => $json).at(0).toJsonString() }}',
		'{{ [1].map(x => $json).find(x => true).toJsonString() }}',
		'{{ [1].map(x => $json).filter(x => true)[0].toJsonString() }}',
		'{{ [1].map(x => $json).slice(0)[0].toJsonString() }}',
		'{{ [1].map(x => $json).toReversed()[0].toJsonString() }}',
		'{{ [].concat([1].map(x => $json))[0].toJsonString() }}',
		// Extension called on array containing a root
		'{{ [1].map(x => $json).toJsonString() }}',
		'{{ [1].map(x => $parameter).toJsonString() }}',
		// Callback parameter bound to element from root-containing array
		'{{ [1].map(x => $json).map(y => y.toJsonString()) }}',
		'{{ [1].map(x => $parameter).some(y => y.isEmpty()) }}',
	])('declines extension call that can receive or contain a root: %s', (expr) => {
		expect(isNativelyEvaluable(expr)).toBe(false);
	});

	it.each([
		// Plain data read off a root stays native
		'{{ $json.item.toJsonString() }}',
		'{{ $json.item.name.isEmpty() }}',
		'{{ [1].map(x => $json.item)[0].toJsonString() }}',
		'{{ [1].map(x => $json.item).at(0).toJsonString() }}',
		'{{ [1].map(x => $json.item).find(x => true).toJsonString() }}',
		'{{ [1].map(x => $json.item).map(y => y.toJsonString()) }}',
		'{{ $json.names.map(n => n.toUpperCase()).toJsonString() }}',
		"{{ $('Source').item.json.toJsonString() }}",
	])('keeps extension call on plain workflow data native: %s', (expr) => {
		expect(isNativelyEvaluable(expr)).toBe(true);
	});
});
