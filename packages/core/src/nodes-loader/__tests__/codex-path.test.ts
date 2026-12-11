import path from 'node:path';

import { codexPathOf } from '../directory-loader';

describe('codexPathOf', () => {
	it.each([
		[path.join('dist', 'nodes', 'Slack'), 'Slack.node.js'],
		[path.join('dist', 'nodes', 'Slack'), 'Slack.node.cjs'],
		[path.join('dist', 'nodes', 'Slack'), 'Slack.node.mjs'],
		[path.resolve('custom'), 'Slack.node.js'],
	])('reads the codex of %s/%s from Slack.node.json', (folder, nodeFile) => {
		expect(codexPathOf(path.join(folder, nodeFile))).toBe(path.join(folder, 'Slack.node.json'));
	});
});
