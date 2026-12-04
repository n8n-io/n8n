import { codexPathOf } from '../directory-loader';

describe('codexPathOf', () => {
	it.each([
		['dist/nodes/Slack/Slack.node.js', 'dist/nodes/Slack/Slack.node.json'],
		['dist/nodes/Slack/Slack.node.cjs', 'dist/nodes/Slack/Slack.node.json'],
		['dist/nodes/Slack/Slack.node.mjs', 'dist/nodes/Slack/Slack.node.json'],
		['/home/node/.n8n/custom/Slack.node.js', '/home/node/.n8n/custom/Slack.node.json'],
	])('reads the codex of %s from %s', (nodeFilePath, codexFilePath) => {
		expect(codexPathOf(nodeFilePath)).toBe(codexFilePath);
	});
});
