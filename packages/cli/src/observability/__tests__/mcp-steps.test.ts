import {
	MAX_STEP_SPANS,
	MCP_ATTR,
	McpObservability,
	traceMcpStep,
	type InternalMetrics,
	type McpToolCallTrace,
} from '@n8n/backend-services/observability';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { mock } from 'vitest-mock-extended';

// Here and not in `@n8n/backend-services`, because that package has no tracing SDK.
describe('traceMcpStep', () => {
	const exporter = new InMemorySpanExporter();
	const step = { name: 'file read', attributes: { [MCP_ATTR.FILE_ID]: 'file-1' } };
	const work = async () => await Promise.resolve('content');
	let toolTrace: McpToolCallTrace;

	const spansOf = (name: string) =>
		exporter.getFinishedSpans().filter((span) => span.name === name);
	const endTool = () =>
		toolTrace.end({ status: 'success', clientName: 'Claude Code', durationMs: 1 });

	beforeEach(() => {
		exporter.reset();
		new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();
		toolTrace = new McpObservability(mock<InternalMetrics>())
			.startRequest({
				method: 'tools/call',
				httpMethod: 'POST',
				serverType: 'custom',
				preview: false,
			})
			.startToolCall({
				toolName: 'read_resource',
				toolKind: 'resource',
				toolArguments: {},
				startedAt: new Date(),
			});
	});

	afterEach(() => {
		trace.disable();
		context.disable();
	});

	it('only runs the work outside an MCP call', async () => {
		await expect(traceMcpStep(step, work)).resolves.toBe('content');

		expect(exporter.getFinishedSpans()).toEqual([]);
	});

	it('adds no span after the tool call ended', async () => {
		await toolTrace.run(async () => {
			endTool();
			await expect(traceMcpStep(step, work)).resolves.toBe('content');
		});

		expect(spansOf('file read')).toEqual([]);
	});

	it('does not make an MCP span active for the work', async () => {
		const activeSpan = await toolTrace.run(
			async () =>
				await traceMcpStep(step, async () => await Promise.resolve(trace.getActiveSpan())),
		);

		expect(activeSpan).toBeUndefined();
		expect(spansOf('file read')).toHaveLength(1);
	});

	it('records the type of an error, but not its message', async () => {
		const failure = new TypeError('maya@example.com is not a number');

		await expect(
			toolTrace.run(
				async () => await traceMcpStep(step, async () => await Promise.reject(failure)),
			),
		).rejects.toBe(failure);

		const [span] = spansOf('file read');
		expect(span.attributes).toEqual({
			[MCP_ATTR.FILE_ID]: 'file-1',
			[MCP_ATTR.ERROR_TYPE]: 'TypeError',
		});
		expect(span.events).toEqual([]);
		expect(span.status).toEqual({ code: SpanStatusCode.ERROR });
	});

	it('cuts a long text attribute, because an ID can come from the client', async () => {
		const id = 'x'.repeat(300);

		await toolTrace.run(
			async () =>
				await traceMcpStep(
					{
						name: 'file read',
						attributes: { [MCP_ATTR.FILE_ID]: id },
						resultAttributes: () => ({ [MCP_ATTR.DATA_TABLE_ID]: id }),
					},
					work,
				),
		);

		const [span] = spansOf('file read');
		expect(span.attributes).toEqual({
			[MCP_ATTR.FILE_ID]: 'x'.repeat(255),
			[MCP_ATTR.DATA_TABLE_ID]: 'x'.repeat(255),
		});
	});

	it('limits the spans of one call and counts the others', async () => {
		await toolTrace.run(async () => {
			for (let i = 0; i < MAX_STEP_SPANS + 2; i++) await traceMcpStep(step, work);
		});
		endTool();

		expect(spansOf('file read')).toHaveLength(MAX_STEP_SPANS);
		const [toolSpan] = spansOf('execute_tool read_resource');
		expect(toolSpan.attributes[MCP_ATTR.OMITTED_STEP_COUNT]).toBe(2);
	});
});
