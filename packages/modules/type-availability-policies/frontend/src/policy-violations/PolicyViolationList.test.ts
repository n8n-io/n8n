import type { PolicyViolation } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import { describe, expect, it } from 'vitest';

import PolicyViolationList from './PolicyViolationList.vue';
import type { PolicyViolationListItem } from './policyViolations';

const SLACK_NODE_TYPE = 'n8n-nodes-base.slack';
const TELEGRAM_NODE_TYPE = 'n8n-nodes-base.telegram';
const GITHUB_CREDENTIAL_TYPE = 'githubApi';

function nodeTypeViolation(subject: string, scope: string): PolicyViolation {
	return {
		kind: 'node-type-unavailable',
		checkId: 'node-type-availability',
		message: `Node type "${subject}" is blocked`,
		subject,
		subjectType: 'nodeType',
		scope,
	};
}

const slackOnInstance = nodeTypeViolation(SLACK_NODE_TYPE, 'instance');
const telegramInProject = nodeTypeViolation(TELEGRAM_NODE_TYPE, 'project');

const githubCredentialOnInstance: PolicyViolation = {
	kind: 'credential-type-unavailable',
	checkId: 'credential-type-availability',
	message: `Credential type "${GITHUB_CREDENTIAL_TYPE}" is blocked by an instance policy`,
	subject: GITHUB_CREDENTIAL_TYPE,
	subjectType: 'credentialType',
	scope: 'instance',
};

const renderComponent = createComponentRenderer(PolicyViolationList, {
	props: { violations: [slackOnInstance] },
});

function groupTexts(groups: HTMLElement[]) {
	return groups.map((group) =>
		within(group)
			.getAllByTestId('policy-violation')
			.map((line) => line.textContent?.trim()),
	);
}

describe('PolicyViolationList', () => {
	it('groups the violations under one heading for each scope, instance first', () => {
		const { getAllByTestId } = renderComponent({
			props: {
				violations: [telegramInProject, slackOnInstance, githubCredentialOnInstance],
			},
		});

		expect(getAllByTestId('policy-violation-scope').map((heading) => heading.textContent)).toEqual([
			'Restricted on this instance',
			'Restricted in this project',
		]);
		expect(groupTexts(getAllByTestId('policy-violation-group'))).toEqual([
			[`${SLACK_NODE_TYPE} node`, `${GITHUB_CREDENTIAL_TYPE} credential`],
			[`${TELEGRAM_NODE_TYPE} node`],
		]);
	});

	it('names each type by the display name the host resolved', () => {
		const labels: Record<string, string> = { [SLACK_NODE_TYPE]: 'Slack', githubApi: 'GitHub API' };
		const { getAllByTestId } = renderComponent({
			props: {
				violations: [slackOnInstance, githubCredentialOnInstance],
				labelOf: ({ subject }: PolicyViolationListItem) => (subject ? labels[subject] : undefined),
			},
		});

		expect(getAllByTestId('policy-violation').map((line) => line.textContent?.trim())).toEqual([
			'Slack node',
			'GitHub API credential',
		]);
	});

	it('shows the backend message for an unknown kind, and the raw heading for an unknown scope', () => {
		const unknownKind = { ...slackOnInstance, kind: 'node-type-retired', scope: 'team' };
		const withoutScope: PolicyViolation = {
			kind: 'workflow-start-denied',
			checkId: 'workflow-start',
			message: 'This project cannot start workflows',
		};
		const { getAllByTestId } = renderComponent({
			props: { violations: [withoutScope, unknownKind] },
		});

		expect(getAllByTestId('policy-violation-scope').map((heading) => heading.textContent)).toEqual([
			'team',
		]);
		expect(groupTexts(getAllByTestId('policy-violation-group'))).toEqual([
			[unknownKind.message],
			['This project cannot start workflows'],
		]);
	});

	it('lists deprecated node types under their own heading, once per type', () => {
		const deprecated: PolicyViolation = {
			kind: 'node-type-deprecated',
			checkId: 'deprecated-nodes',
			message: 'Cannot use a "n8n-nodes-base.function" node ("Function")',
			subject: 'n8n-nodes-base.function',
			subjectType: 'nodeType',
		};
		const { getAllByTestId } = renderComponent({
			props: {
				violations: [deprecated, { ...deprecated, message: 'Cannot use … ("Function1")' }],
				labelOf: () => 'Function',
			},
		});

		expect(getAllByTestId('policy-violation-scope').map((heading) => heading.textContent)).toEqual([
			'Deprecated. Replace or remove these nodes.',
		]);
		expect(groupTexts(getAllByTestId('policy-violation-group'))).toEqual([['Function node']]);
	});

	describe('with the version move hint', () => {
		const deprecatedType: PolicyViolation = {
			kind: 'node-type-deprecated',
			checkId: 'deprecated-nodes',
			message: 'Cannot use a "n8n-nodes-base.function" node ("Function")',
			subject: 'n8n-nodes-base.function',
			subjectType: 'nodeType',
		};
		const deprecatedVersion: PolicyViolation = {
			kind: 'node-type-deprecated',
			checkId: 'deprecated-node-version',
			message: 'Version 1 of the Slack node is deprecated. Move "Slack" to a supported version.',
			subject: SLACK_NODE_TYPE,
			subjectType: 'nodeType',
		};
		const versionHeading =
			"Deprecated version. Move these nodes to a supported version in the node's Settings tab.";
		const typeHeading = 'Deprecated. Replace or remove these nodes.';

		function headingsAndTexts(violations: PolicyViolation[], versionMoveHint: boolean) {
			const { getAllByTestId } = renderComponent({
				props: { violations, versionMoveHint, labelOf: () => 'Slack' },
			});
			return {
				headings: getAllByTestId('policy-violation-scope').map((heading) => heading.textContent),
				texts: groupTexts(getAllByTestId('policy-violation-group')),
			};
		}

		it('lists a deprecated version under the move heading when the hint is on', () => {
			expect(headingsAndTexts([deprecatedVersion], true)).toEqual({
				headings: [versionHeading],
				texts: [['Slack node']],
			});
		});

		it('keeps the deprecated heading for a deprecated version when the hint is off', () => {
			expect(headingsAndTexts([deprecatedVersion], false).headings).toEqual([typeHeading]);
		});

		it('keeps the deprecated heading for a deprecated node type when the hint is on', () => {
			expect(headingsAndTexts([deprecatedType], true).headings).toEqual([typeHeading]);
		});

		it('splits a mixed list into a version group and a node type group', () => {
			expect(headingsAndTexts([deprecatedVersion, deprecatedType], true)).toEqual({
				headings: [versionHeading, typeHeading],
				texts: [['Slack node'], ['Slack node']],
			});
		});
	});

	it('lists an n8n policy under the heading of its kind, not under the admin scope heading', () => {
		const excludedByN8n: PolicyViolation = {
			kind: 'node-type-unavailable',
			checkId: 'node-soft-exclude',
			message: 'Cannot add or change the "n8n-nodes-base.ssh" node ("SSH")',
			subject: 'n8n-nodes-base.ssh',
			subjectType: 'nodeType',
			scope: 'instance',
			managedBy: 'n8n',
		};
		const deprecatedByN8n: PolicyViolation = {
			...excludedByN8n,
			kind: 'node-type-deprecated',
			subject: 'n8n-nodes-base.git',
		};
		const { getAllByTestId } = renderComponent({
			props: { violations: [excludedByN8n, deprecatedByN8n, slackOnInstance] },
		});

		expect(getAllByTestId('policy-violation-scope').map((heading) => heading.textContent)).toEqual([
			'Restricted on this instance',
			'Not available. Remove these nodes.',
			'Deprecated. Replace or remove these nodes.',
		]);
		expect(groupTexts(getAllByTestId('policy-violation-group'))).toEqual([
			[`${SLACK_NODE_TYPE} node`],
			['n8n-nodes-base.ssh node'],
			['n8n-nodes-base.git node'],
		]);
	});

	it('lists a repeated violation once', () => {
		const { getAllByTestId } = renderComponent({
			props: { violations: [slackOnInstance, { ...slackOnInstance }] },
		});

		expect(getAllByTestId('policy-violation')).toHaveLength(1);
	});

	it('makes only a jumpable type a link and emits its violation', async () => {
		const { getAllByTestId, emitted } = renderComponent({
			props: {
				violations: [slackOnInstance, githubCredentialOnInstance, telegramInProject],
				isJumpable: ({ subject }: PolicyViolationListItem) => subject !== TELEGRAM_NODE_TYPE,
			},
		});

		const jumps = getAllByTestId('policy-violation-jump');
		expect(jumps).toHaveLength(2);

		await userEvent.click(jumps[1]);

		expect(emitted().jump).toEqual([[githubCredentialOnInstance]]);
	});
});
