import { describe, expect, it } from 'vitest';

import type { TimelineEvent } from '../execution-recorder';
import { latestSessionActivity } from '../utils/latest-session-activity';

const tool: Extract<TimelineEvent, { type: 'tool-call' }> = {
	type: 'tool-call',
	kind: 'node',
	name: 'send_mail',
	toolCallId: 'tool-1',
	input: { secret: 'private input' },
	output: { secret: 'private output' },
	startTime: 10,
	endTime: 30,
	success: true,
	nodeDisplayName: 'Send report',
};

describe('latestSessionActivity', () => {
	it('returns no activity for missing timelines and input events', () => {
		expect(latestSessionActivity(null)).toBeNull();
		expect(latestSessionActivity([])).toBeNull();
		expect(
			latestSessionActivity([{ type: 'input', messageId: 'message-1', timestamp: 100 }]),
		).toBeNull();
	});

	it('uses tool completion time without exposing input or output', () => {
		expect(
			latestSessionActivity([
				tool,
				{ type: 'reasoning', content: 'Private reasoning', timestamp: 20 },
			]),
		).toEqual({ type: 'tool-call', toolName: 'send_mail', displayName: 'Send report' });
	});

	it.each(['text', 'reasoning'] as const)(
		'prefers an unfinished tool over %s recorded after the tool starts',
		(type) => {
			const precedingBlock: TimelineEvent = {
				type,
				content: 'Private content',
				timestamp: 20,
				endTime: 41,
			};
			const runningTool: TimelineEvent = { ...tool, startTime: 40, endTime: 0 };
			for (const timeline of [
				[precedingBlock, runningTool],
				[runningTool, precedingBlock],
			]) {
				expect(latestSessionActivity(timeline)).toEqual({
					type: 'tool-call',
					toolName: 'send_mail',
					displayName: 'Send report',
				});
			}
		},
	);

	it('selects the last unfinished tool when tools run together', () => {
		expect(
			latestSessionActivity([
				{ ...tool, name: 'first_tool', startTime: 40, endTime: 0 },
				{ ...tool, startTime: 41, endTime: 0 },
			]),
		).toEqual({ type: 'tool-call', toolName: 'send_mail', displayName: 'Send report' });
	});

	it('uses later text and reasoning without exposing content', () => {
		expect(
			latestSessionActivity([tool, { type: 'text', content: 'Private response', timestamp: 40 }]),
		).toEqual({ type: 'text' });
		expect(
			latestSessionActivity([
				tool,
				{ type: 'reasoning', content: 'Private reasoning', timestamp: 40 },
			]),
		).toEqual({ type: 'reasoning' });
	});

	it('keeps workflow names and raw built-in tool names distinct', () => {
		expect(
			latestSessionActivity([
				{ ...tool, nodeDisplayName: undefined, workflowName: 'Weekly report' },
			]),
		).toEqual({ type: 'tool-call', toolName: 'send_mail', displayName: 'Weekly report' });
		expect(
			latestSessionActivity([{ ...tool, name: 'web_search', nodeDisplayName: undefined }]),
		).toEqual({ type: 'tool-call', toolName: 'web_search', displayName: undefined });
	});
});
