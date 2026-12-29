import type { TimelineEvent } from '../../execution-recorder';
import { toolCallTimeMs } from '../tool-call-time';

const tool = (startTime: number, endTime: number): TimelineEvent => ({
	type: 'tool-call',
	kind: 'node',
	name: 'tool',
	toolCallId: `${startTime}-${endTime}`,
	input: {},
	output: {},
	startTime,
	endTime,
	success: true,
});

describe('toolCallTimeMs', () => {
	it('is zero without a timeline or without tool calls', () => {
		expect(toolCallTimeMs(null)).toBe(0);
		expect(toolCallTimeMs([{ type: 'text', content: 'hi', timestamp: 1 }])).toBe(0);
	});

	it('adds up the tool calls that run one after the other', () => {
		expect(toolCallTimeMs([tool(0, 100), tool(500, 800)])).toBe(400);
	});

	it('counts the time of tool calls that overlap once', () => {
		expect(toolCallTimeMs([tool(0, 300), tool(100, 200), tool(250, 400)])).toBe(400);
	});

	it('ignores a tool call that ends before it starts', () => {
		expect(toolCallTimeMs([tool(300, 100), tool(0, 50)])).toBe(50);
	});
});
