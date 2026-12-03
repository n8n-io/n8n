import { isMcpToolExposed, mergeRegistryLayers, type RegistryLayer } from '../merge';
import { makeAction, makeManifest } from './fixtures';

const n8nLayer = (manifest = makeManifest()): RegistryLayer => ({
	endpointId: 'n8n',
	endpointName: 'n8n',
	priority: 0,
	entries: [{ kind: 'manifest', data: manifest }],
});

describe('mergeRegistryLayers', () => {
	it('returns base manifests with provenance', () => {
		const result = mergeRegistryLayers([n8nLayer()]);
		expect(result.errors).toEqual([]);
		expect(result.integrations).toHaveLength(1);
		expect(result.integrations[0].source.endpointId).toBe('n8n');
		expect(result.integrations[0].actions.map((a) => a.change)).toEqual(['original', 'original']);
	});

	it('applies a patch overlay', () => {
		const overlay: RegistryLayer = {
			endpointId: 'ghe',
			endpointName: 'GHE',
			priority: 10,
			entries: [
				{
					kind: 'overlay',
					data: {
						slug: 'github',
						mode: 'patch',
						baseUrl: 'https://ghe.acme.internal/api/v3',
						allowedHosts: ['ghe.acme.internal'],
						removeActions: ['create_issue'],
						addActions: [
							makeAction('list_team_repos'),
							makeAction('list_issues', { title: 'Changed' }),
						],
						mcp: null,
					},
				},
			],
		};

		// Layers are sorted by priority, so the order of the input does not matter.
		const result = mergeRegistryLayers([overlay, n8nLayer()]);
		expect(result.errors).toEqual([]);

		const [github] = result.integrations;
		expect(github.manifest.baseUrl).toBe('https://ghe.acme.internal/api/v3');
		expect(github.manifest.mcp).toBeUndefined();
		expect(github.mcpRemovedBy?.endpointId).toBe('ghe');
		expect(github.patchedBy.map((p) => p.endpointId)).toEqual(['ghe']);
		expect(github.removedActions).toEqual([
			{ name: 'create_issue', by: { endpointId: 'ghe', endpointName: 'GHE' } },
		]);
		expect(github.actions.map((a) => [a.action.name, a.change, a.origin.endpointId])).toEqual([
			['list_issues', 'replaced', 'ghe'],
			['list_team_repos', 'added', 'ghe'],
		]);
		expect(github.manifest.actions.map((a) => a.name)).toEqual(['list_issues', 'list_team_repos']);
	});

	it('hides an integration', () => {
		const result = mergeRegistryLayers([
			n8nLayer(),
			{
				endpointId: 'acme',
				endpointName: 'Acme',
				priority: 5,
				entries: [{ kind: 'overlay', data: { slug: 'github', mode: 'hide' } }],
			},
		]);
		expect(result.integrations).toEqual([]);
		expect(result.hidden).toEqual([
			{ slug: 'github', by: { endpointId: 'acme', endpointName: 'Acme' } },
		]);
	});

	it('replaces a manifest from a higher layer', () => {
		const result = mergeRegistryLayers([
			n8nLayer(),
			{
				endpointId: 'acme',
				endpointName: 'Acme',
				priority: 5,
				entries: [{ kind: 'manifest', data: makeManifest({ title: 'Acme GitHub', actions: [] }) }],
			},
		]);
		expect(result.integrations[0].manifest.title).toBe('Acme GitHub');
		expect(result.integrations[0].source.endpointId).toBe('acme');
	});

	it('reports an overlay without a base manifest', () => {
		const result = mergeRegistryLayers([
			{
				endpointId: 'acme',
				endpointName: 'Acme',
				priority: 5,
				entries: [{ kind: 'overlay', data: { slug: 'jira', mode: 'patch' } }],
			},
		]);
		expect(result.errors).toEqual([
			expect.objectContaining({ slug: 'jira', message: 'No lower layer defines this integration' }),
		]);
	});

	it('drops an integration that an overlay makes invalid', () => {
		const result = mergeRegistryLayers([
			n8nLayer(),
			{
				endpointId: 'acme',
				endpointName: 'Acme',
				priority: 5,
				entries: [
					{ kind: 'overlay', data: { slug: 'github', mode: 'patch', baseUrl: 'https://evil.com' } },
				],
			},
		]);
		expect(result.integrations).toEqual([]);
		expect(result.errors[0]).toMatchObject({ endpointId: 'acme', slug: 'github' });
	});

	it('adds removed MCP tools to the exclude list', () => {
		const result = mergeRegistryLayers([
			n8nLayer(),
			{
				endpointId: 'acme',
				endpointName: 'Acme',
				priority: 5,
				entries: [
					{
						kind: 'overlay',
						data: { slug: 'github', mode: 'patch', removeMcpTools: ['push_files'] },
					},
				],
			},
		]);
		const binding = result.integrations[0].manifest.mcp;
		expect(binding?.exclude).toEqual(['push_files']);
		expect(isMcpToolExposed(binding!, 'push_files')).toBe(false);
		expect(isMcpToolExposed(binding!, 'search_code')).toBe(true);
	});
});
