import { NodesConfig } from '@n8n/config';
import type { Logger } from '@n8n/backend-common';
import type {
	INodeType,
	INodeTypeBaseDescription,
	INodeTypeDescription,
	LoadedClass,
} from 'n8n-workflow';
import { NodeVersionNotFoundError, VersionedNodeType } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import type { SoftExcludeEntry } from '@/node-soft-exclude/node-soft-exclude.types';
import { NodeTypes } from '@/node-types';

const reason = { message: 'Risky node' };

describe('NodeTypes with soft exclude', () => {
	let nodeTypes: NodeTypes;
	let softExclude: NodeSoftExcludeService;
	let v1: INodeType;
	let v2: INodeType;

	const setUp = async (entries: SoftExcludeEntry[]) => {
		softExclude = new NodeSoftExcludeService(mock<Logger>(), new NodesConfig());
		softExclude.registerSource({ id: 'test', load: async () => entries });
		await softExclude.load();

		v1 = { description: { name: 'n8n-nodes-base.risky', version: 1 } as INodeTypeDescription };
		v2 = { description: { name: 'n8n-nodes-base.risky', version: 2 } as INodeTypeDescription };
		const risky: LoadedClass<VersionedNodeType> = {
			sourcePath: '',
			type: new VersionedNodeType(
				{ 1: v1, 2: v2 },
				mock<INodeTypeBaseDescription>({
					name: 'n8n-nodes-base.risky',
					displayName: 'Risky',
					defaultVersion: 2,
				}),
			),
		};

		const loadNodesAndCredentials = mock<LoadNodesAndCredentials>({ excludeNodes: [] });
		loadNodesAndCredentials.getNode.mockReturnValue(risky);
		nodeTypes = new NodeTypes(mock<Logger>(), loadNodesAndCredentials, softExclude);
	};

	it('throws for an excluded version, as for a version that does not exist', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'excluded', reason }]);

		expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 1)).toThrow(
			NodeVersionNotFoundError,
		);
		expect(nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 2)).toBe(v2);
	});

	it('leaves an excluded version out of the supported versions', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'excluded', reason }]);

		expect(nodeTypes.getSupportedVersions('n8n-nodes-base.risky')).toEqual([2]);
	});

	it('marks a blocked version as deprecated and hidden', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'blocked', reason }]);

		const blocked = nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 1);
		const open = nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 2);

		expect(blocked.description).toEqual(
			expect.objectContaining({ deprecated: true, hidden: true }),
		);
		expect(open.description.deprecated).toBeUndefined();
	});

	it('marks a blocked node in the descriptions that the editor reads', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', mode: 'blocked', reason }]);

		const { description } = nodeTypes.getWithSourcePath('n8n-nodes-base.risky', 2);

		expect(description).toEqual(expect.objectContaining({ deprecated: true, hidden: true }));
	});
});
