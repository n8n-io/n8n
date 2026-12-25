// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import {
	addUserWorkflowId,
	canRunOnItsOwn,
	hasOnlyManualTrigger,
	readUserWorkflowIds,
} from './manualWorkflowRunsOnItsOwn.utils';

const manual = { type: 'n8n-nodes-base.manualTrigger' };
const schedule = { type: 'n8n-nodes-base.scheduleTrigger' };
const webhook = { type: 'n8n-nodes-base.webhook' };
const errorTrigger = { type: 'n8n-nodes-base.errorTrigger' };
const slack = { type: 'n8n-nodes-base.slack' };

describe('canRunOnItsOwn', () => {
	it.each([
		['a schedule', [schedule, slack], true],
		['a webhook', [webhook, slack], true],
		['a schedule next to a manual trigger', [manual, schedule], true],
		['a manual trigger only', [manual, slack], false],
		['a disabled schedule', [{ ...schedule, disabled: true }, slack], false],
		['an error trigger only', [errorTrigger, slack], false],
		['no trigger', [slack], false],
	])('%s → %s', (_label, nodes, expected) => {
		expect(canRunOnItsOwn(nodes)).toBe(expected);
	});
});

describe('hasOnlyManualTrigger', () => {
	it.each([
		['a manual trigger only', [manual, slack], true],
		['a manual trigger next to a schedule', [manual, schedule, slack], false],
		['a manual trigger next to a webhook', [manual, webhook, slack], false],
		[
			'a manual trigger next to a disabled schedule',
			[manual, { ...schedule, disabled: true }],
			true,
		],
		['a manual trigger next to an error trigger', [manual, errorTrigger], true],
		['a disabled manual trigger', [{ ...manual, disabled: true }, slack], false],
		['no trigger', [slack], false],
	])('%s → %s', (_label, nodes, expected) => {
		expect(hasOnlyManualTrigger(nodes)).toBe(expected);
	});
});

describe('user workflow ids', () => {
	it('keeps the ids of each user apart', () => {
		let stored = addUserWorkflowId(null, 'user-a', 'wf-1');
		stored = addUserWorkflowId(stored, 'user-b', 'wf-2');
		stored = addUserWorkflowId(stored, 'user-a', 'wf-1');

		expect(readUserWorkflowIds(stored, 'user-a')).toEqual(['wf-1']);
		expect(readUserWorkflowIds(stored, 'user-b')).toEqual(['wf-2']);
		expect(readUserWorkflowIds(stored, undefined)).toEqual([]);
	});
});
// EOF Experiment cleanup
