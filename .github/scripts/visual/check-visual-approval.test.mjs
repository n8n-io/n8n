import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { APPROVAL_LABEL, evaluateVisualApproval } from './check-visual-approval.mjs';

const PUSHED_AT = '2026-12-03T10:00:00Z';
const permissions = { reviewer: 'write', admin: 'admin', triager: 'read', author: 'write' };

const labelEvent = (event, login, createdAt) => ({
	event,
	label: { name: APPROVAL_LABEL },
	actor: { login },
	created_at: createdAt,
});

const evaluate = (overrides) =>
	evaluateVisualApproval({
		labels: [APPROVAL_LABEL],
		events: [labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z')],
		prAuthor: 'author',
		headPushedAt: PUSHED_AT,
		getPermission: async (login) => permissions[login],
		...overrides,
	});

describe('evaluateVisualApproval', () => {
	it('approves a label from someone else with write access after the push', async () => {
		assert.deepEqual(await evaluate({}), {
			approved: true,
			login: 'reviewer',
			at: '2026-12-03T11:00:00Z',
		});
	});

	it('approves a label from an admin', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'admin', '2026-12-03T11:00:00Z')],
		});
		assert.equal(result.approved, true);
	});

	it('rejects a PR without the label', async () => {
		const result = await evaluate({ labels: ['Do Not Merge'] });
		assert.equal(result.approved, false);
		assert.match(result.reason, /no `visual:approved` label/);
	});

	it('rejects a label from the PR author', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'Author', '2026-12-03T11:00:00Z')],
		});
		assert.equal(result.approved, false);
		assert.match(result.reason, /is the PR author/);
	});

	it('rejects a label from a triage-only user', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'triager', '2026-12-03T11:00:00Z')],
		});
		assert.equal(result.approved, false);
		assert.match(result.reason, /needs write access/);
	});

	it('rejects a label added before the head commit was pushed', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'reviewer', '2026-12-03T09:00:00Z')],
		});
		assert.equal(result.approved, false);
		assert.match(result.reason, /before the last push/);
	});

	it('approves a label removed and added again after the push', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'reviewer', '2026-12-03T09:00:00Z'),
				labelEvent('unlabeled', 'reviewer', '2026-12-03T10:30:00Z'),
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
			],
		});
		assert.equal(result.approved, true);
	});

	it('reads the latest label event, not the first one', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'author', '2026-12-03T12:00:00Z'),
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
			],
		});
		assert.match(result.reason, /is the PR author/);
	});

	it('ignores events of other labels', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
				{ ...labelEvent('labeled', 'author', '2026-12-03T12:00:00Z'), label: { name: 'other' } },
			],
		});
		assert.equal(result.approved, true);
	});

	it('rejects a label whose event has no actor', async () => {
		const result = await evaluate({
			events: [{ ...labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'), actor: null }],
		});
		assert.match(result.reason, /Cannot find who added the label/);
	});
});
