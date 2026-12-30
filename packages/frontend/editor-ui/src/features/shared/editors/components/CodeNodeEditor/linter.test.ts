import { forceLinting, forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { waitFor } from '@testing-library/vue';
import type { CodeExecutionMode } from 'n8n-workflow';

import { useLinter } from './linter';

const lint = async (mode: CodeExecutionMode, doc: string) => {
	const linter = useLinter(mode, 'javaScript');
	const view = new EditorView({ doc, extensions: [linter.value], parent: document.body });
	const found: Array<[string, string]> = [];

	forceLinting(view);
	await waitFor(() => {
		found.length = 0;
		forEachDiagnostic(view.state, ({ message }, from, to) => {
			found.push([view.state.sliceDoc(from, to), message]);
		});
		expect(found.length).toBeGreaterThan(0);
	});
	view.destroy();

	return found;
};

describe('useLinter', () => {
	it.each([
		[
			'$input.itemMatching()\nreturn {}',
			'itemMatching',
			"Method `$input.itemMatching()` is only available in the 'Run Once for All Items' mode.",
		],
		[
			'$input.all()\nreturn {}',
			'all',
			"Method `$input.all()` is only available in the 'Run Once for All Items' mode.",
		],
		[
			'$input.first()\nreturn {}',
			'first',
			"Method `$input.first()` is only available in the 'Run Once for All Items' mode.",
		],
		[
			'$input.item()\nreturn {}',
			'$input.item()',
			'`item` is a property to access, not a method to call. Did you mean `.item` without brackets?',
		],
		[
			'return []',
			'return []',
			"Code doesn't return an object. Array found instead. Please return an object representing the output item",
		],
	])('reports %j in the each-item mode', async (doc, text, message) => {
		expect(await lint('runOnceForEachItem', doc)).toContainEqual([text, message]);
	});

	it.each([
		[
			'$input.itemMatching()\nreturn []',
			'itemMatching()',
			'`.itemMatching()` expects an item index to be passed in as its argument.',
		],
		[
			'$input.item\nreturn []',
			'item',
			"`.item` only works correctly in 'Run Once for Each Item' mode. It will always return the first item here. Use `.first()` instead.",
		],
		['$input.first(1)\nreturn []', 'first', '`$input.first()` expects no argument.'],
		[
			'return',
			'return',
			"Code doesn't return items properly. Please return an array of objects, one for each item you would like to output.",
		],
	])('reports %j in the all-items mode', async (doc, text, message) => {
		expect(await lint('runOnceForAllItems', doc)).toContainEqual([text, message]);
	});
});
