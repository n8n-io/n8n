import { describe, expect, it } from 'vitest';

import type { ArtifactToolCall, ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import { collectRestrictedTypeViolations } from '@/features/ai/instanceAi/restrictedTypes';

const gmailTrigger = {
	kind: 'node-type-unavailable',
	checkId: 'node-type-availability',
	message: 'Node type "n8n-nodes-base.gmailTrigger" is blocked by an instance policy',
	subject: 'n8n-nodes-base.gmailTrigger',
	subjectType: 'nodeType',
	scope: 'instance',
};

function call(
	toolName: string,
	result: unknown,
	args: Record<string, unknown> = {},
): ArtifactToolCall {
	return { toolCallId: `${toolName}-${Math.random()}`, toolName, args, result, isLoading: false };
}

function turns(...toolCalls: ArtifactToolCall[]): ArtifactTurn[] {
	return [{ id: 'turn-1', role: 'assistant', isLive: false, toolCalls }];
}

describe('collectRestrictedTypeViolations', () => {
	it.each(['search_nodes', 'get_node_types', 'workflow_builder_build_workflow'])(
		'reads the violations of %s',
		(toolName) => {
			expect(
				collectRestrictedTypeViolations(turns(call(toolName, { violations: [gmailTrigger] }))),
			).toEqual([gmailTrigger]);
		},
	);

	it('reads a credential type violation', () => {
		const credential = {
			...gmailTrigger,
			kind: 'credential-type-unavailable',
			subject: 'gmailOAuth2',
			subjectType: 'credentialType',
			scope: 'project',
			projectId: 'project-1',
		};

		expect(
			collectRestrictedTypeViolations(
				turns(call('workflow_builder_build_workflow', { violations: [credential] })),
			),
		).toEqual([credential]);
	});

	it.each([
		['an older result without violations', { results: [], restrictedMatches: [] }],
		['malformed violations', { violations: [{ kind: 'node-type-unavailable' }] }],
		['an empty list', { violations: [] }],
		['no result', undefined],
	])('adds nothing for %s', (_, result) => {
		expect(collectRestrictedTypeViolations(turns(call('search_nodes', result)))).toEqual([]);
	});

	it('ignores violations from a tool that does not report restricted types', () => {
		expect(
			collectRestrictedTypeViolations(turns(call('some_mcp_tool', { violations: [gmailTrigger] }))),
		).toEqual([]);
	});

	it('ignores violations that are not about a type', () => {
		const limit = { kind: 'execution-limit', checkId: 'limit', message: 'Limit reached', limit: 5 };

		expect(
			collectRestrictedTypeViolations(turns(call('search_nodes', { violations: [limit] }))),
		).toEqual([]);
	});

	it('keeps one violation for each type, the latest one', () => {
		const later = { ...gmailTrigger, scope: 'project', projectId: 'project-1' };

		expect(
			collectRestrictedTypeViolations(
				turns(
					call('search_nodes', { violations: [gmailTrigger] }),
					call('get_node_types', { violations: [later] }),
				),
			),
		).toEqual([later]);
	});
});
