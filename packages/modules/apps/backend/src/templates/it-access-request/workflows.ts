import { expr, input, insertRow, trigger, updateRows, workflow } from '../shared/workflow-nodes';

const submitRequest = workflow('IT access: Submit request', [
	trigger([
		{ name: 'requester', type: 'string' },
		{ name: 'system', type: 'string' },
		{ name: 'accessLevel', type: 'string' },
		{ name: 'justification', type: 'string' },
	]),
	insertRow('Insert request', 'accessRequests', {
		requester: expr(input('requester')),
		system: expr(input('system')),
		accessLevel: expr(input('accessLevel')),
		justification: expr(input('justification')),
		status: 'pending',
	}),
	insertRow('Log request', 'accessEvents', {
		requestId: expr('$json.id'),
		action: 'requested',
		actor: expr(input('requester')),
	}),
]);

// Only a pending request can get a decision, so a second decision changes nothing.
const decideRequest = workflow('IT access: Decide request', [
	trigger([
		{ name: 'requestId', type: 'number' },
		{ name: 'decision', type: 'string' },
		{ name: 'reviewer', type: 'string' },
	]),
	updateRows(
		'Record decision',
		'accessRequests',
		[
			{ column: 'id', value: expr(input('requestId')) },
			{ column: 'status', value: 'pending' },
		],
		{
			status: expr(`${input('decision')} === 'approved' ? 'approved' : 'denied'`),
			reviewer: expr(input('reviewer')),
			decidedAt: expr('$now.toISO()'),
		},
	),
	insertRow('Log decision', 'accessEvents', {
		requestId: expr('$json.id'),
		action: expr('$json.status'),
		actor: expr(input('reviewer')),
	}),
]);

// Only an approved request can be granted.
const markGranted = workflow('IT access: Mark as granted', [
	trigger([
		{ name: 'requestId', type: 'number' },
		{ name: 'actor', type: 'string' },
	]),
	updateRows(
		'Record grant',
		'accessRequests',
		[
			{ column: 'id', value: expr(input('requestId')) },
			{ column: 'status', value: 'approved' },
		],
		{ status: 'granted', grantedAt: expr('$now.toISO()') },
	),
	insertRow('Log grant', 'accessEvents', {
		requestId: expr('$json.id'),
		action: 'granted',
		actor: expr(input('actor')),
	}),
]);

export const itAccessRequestWorkflows = { submitRequest, decideRequest, markGranted };
