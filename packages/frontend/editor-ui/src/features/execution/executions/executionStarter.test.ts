import type { WorkflowExecuteMode } from 'n8n-workflow';
import { executionStarter } from './executionStarter';

describe('executionStarter', () => {
	it('keeps the account that started the execution, whatever the mode', () => {
		const runBy = { kind: 'user', firstName: 'Ada', lastName: 'Lovelace' } as const;

		expect(executionStarter(runBy, 'webhook')).toEqual(runBy);
	});

	it.each<WorkflowExecuteMode>(['webhook', 'trigger', 'error', 'cli', 'internal', 'integrated'])(
		'shows the %s mode as the source when no account started the execution',
		(mode) => {
			expect(executionStarter(undefined, mode)).toEqual({ kind: 'source', mode });
		},
	);

	it.each<WorkflowExecuteMode>(['manual', 'chat', 'retry', 'evaluation', 'agent'])(
		'stays blank for the %s mode, where an older execution has no recorded account',
		(mode) => {
			expect(executionStarter(undefined, mode)).toBeUndefined();
		},
	);
});
