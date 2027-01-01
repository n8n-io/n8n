import { describe, it, expect } from 'vitest';
import type { WorkflowVersion } from '@n8n/rest-api-client';
import { createTestNode } from '@/__tests__/mocks';
import { useWorkflowDocumentActive } from './useWorkflowDocumentActive';
import {
	useWorkflowDocumentSavedContent,
	type SavedWorkflowContent,
} from './useWorkflowDocumentSavedContent';
import { useWorkflowDocumentVersionData } from './useWorkflowDocumentVersionData';

const publishedNode = createTestNode({ id: 'node-a', name: 'A', parameters: { path: 'orders' } });

const publishedVersion: WorkflowVersion = {
	versionId: 'live',
	workflowId: 'wf-1',
	authors: 'Alice',
	createdAt: '2026-04-01T00:00:00.000Z',
	updatedAt: '2026-04-01T00:00:00.000Z',
	workflowPublishHistory: [],
	name: null,
	description: null,
	nodes: [publishedNode],
	connections: { A: { main: [[{ node: 'B', type: 'main', index: 0 }]] } },
	nodeGroups: [{ id: 'group-1', name: 'Group', nodeIds: ['node-a'] }],
	settings: { engineType: 'v1' },
};

/** The published content, saved again as a new version. */
const restoredContent = (): SavedWorkflowContent => ({
	versionId: 'restored',
	nodes: [structuredClone(publishedNode)],
	connections: structuredClone(publishedVersion.connections),
	nodeGroups: structuredClone(publishedVersion.nodeGroups),
	settings: { executionOrder: 'v1', timezone: 'UTC' },
});

function setup(
	content: SavedWorkflowContent | null,
	published: WorkflowVersion | null = publishedVersion,
) {
	const { activeVersion, setActiveState } = useWorkflowDocumentActive();
	const { versionId, setVersionData } = useWorkflowDocumentVersionData();
	const savedContent = useWorkflowDocumentSavedContent({ versionId, activeVersion });

	setActiveState({ activeVersionId: published?.versionId ?? null, activeVersion: published });
	setVersionData({ versionId: content?.versionId ?? 'restored', name: null, description: null });
	if (content) savedContent.setSavedContent(content);

	return { ...savedContent, setVersionData };
}

describe('useWorkflowDocumentSavedContent', () => {
	it('matches a new version that has the published content', () => {
		expect(setup(restoredContent()).isSavedContentPublished.value).toBe(true);
	});

	it.each<[string, Partial<SavedWorkflowContent>]>([
		['node parameters', { nodes: [{ ...publishedNode, parameters: { path: 'invoices' } }] }],
		['node position', { nodes: [{ ...publishedNode, position: [100, 100] }] }],
		['connections', { connections: {} }],
		['node groups', { nodeGroups: [] }],
		['version-scoped settings', { settings: { executionOrder: 'v1', engineType: 'v2' } }],
	])('does not match when the %s differ', (_, change) => {
		const { isSavedContentPublished } = setup({ ...restoredContent(), ...change });

		expect(isSavedContentPublished.value).toBe(false);
	});

	it('treats missing node groups as no node groups', () => {
		const { isSavedContentPublished } = setup(
			{ ...restoredContent(), nodeGroups: undefined },
			{ ...publishedVersion, nodeGroups: [] },
		);

		expect(isSavedContentPublished.value).toBe(true);
	});

	it('ignores changes that the editor makes to the loaded nodes', () => {
		const content = restoredContent();
		const { isSavedContentPublished } = setup(content);

		content.nodes[0].parameters.httpMethod = 'GET';

		expect(isSavedContentPublished.value).toBe(true);
	});

	it('does not use the content of an earlier version', () => {
		const { isSavedContentPublished, setVersionData } = setup(restoredContent());

		setVersionData({ versionId: 'newer', name: null, description: null });

		expect(isSavedContentPublished.value).toBe(false);
	});

	it('matches the published version itself when the content is unknown', () => {
		const { isSavedContentPublished, setVersionData } = setup(null);
		expect(isSavedContentPublished.value).toBe(false);

		setVersionData({ versionId: 'live', name: null, description: null });

		expect(isSavedContentPublished.value).toBe(true);
	});

	it('does not match when the workflow is not published', () => {
		expect(setup(restoredContent(), null).isSavedContentPublished.value).toBe(false);
	});
});
