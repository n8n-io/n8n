import { trace } from '@opentelemetry/api';

import { OtelTestProvider } from '@/modules/otel/__tests__/support/otel-test-provider';

import { recordStartedExecution } from '../execution-span';

describe('recordStartedExecution', () => {
	let otel: OtelTestProvider;

	beforeEach(() => {
		otel = OtelTestProvider.create({ withContextManager: true });
	});

	afterEach(async () => {
		await otel.shutdown();
	});

	it('links each execution that a tool call starts to the tool call span', () => {
		trace.getTracer('test').startActiveSpan('execute_tool executions', (span) => {
			recordStartedExecution('exec-1', 'wf-1');
			recordStartedExecution('exec-2', 'wf-1');
			span.end();
		});

		const [span] = otel.getFinishedSpans();
		expect(span.attributes).toEqual({
			'n8n.execution.id': 'exec-2',
			'n8n.workflow.id': 'wf-1',
		});
		expect(span.events.map(({ name, attributes }) => ({ name, attributes }))).toEqual([
			{
				name: 'workflow execution started',
				attributes: { 'n8n.execution.id': 'exec-1', 'n8n.workflow.id': 'wf-1' },
			},
			{
				name: 'workflow execution started',
				attributes: { 'n8n.execution.id': 'exec-2', 'n8n.workflow.id': 'wf-1' },
			},
		]);
	});

	it('does nothing outside a span', () => {
		expect(() => recordStartedExecution('exec-1', 'wf-1')).not.toThrow();
		expect(otel.getFinishedSpans()).toEqual([]);
	});
});
