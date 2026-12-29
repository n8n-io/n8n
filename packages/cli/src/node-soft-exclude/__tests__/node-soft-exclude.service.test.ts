import { NodesConfig } from '@n8n/config';
import type { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { INodeTypeDescription } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { NodeSoftExcludeService } from '../node-soft-exclude.service';
import type { NodeSoftExcludeSource, SoftExcludeEntry } from '../node-soft-exclude.types';

vi.mock('@/load-nodes-and-credentials.js', () => ({ LoadNodesAndCredentials: class {} }));

const reason = { message: 'Risky node' };

const source = (entries: SoftExcludeEntry[] | (() => Promise<SoftExcludeEntry[]>), id = 'test') =>
	({
		id,
		load: typeof entries === 'function' ? entries : async () => entries,
	}) satisfies NodeSoftExcludeSource;

const description = (name: string, version: number | number[]) =>
	({ name, version, displayName: name }) as INodeTypeDescription;

describe('NodeSoftExcludeService', () => {
	let service: NodeSoftExcludeService;

	beforeEach(() => {
		service = new NodeSoftExcludeService(mock<Logger>(), new NodesConfig());
	});

	// The two passes in the order that the node registry runs them.
	const applySoftExclude = (descriptions: INodeTypeDescription[]) =>
		service.markBlockedVersions(service.removeExcludedVersions(descriptions));

	const loadEntries = async (entries: SoftExcludeEntry[]) => {
		service.registerSource(source(entries));
		await service.load();
	};

	describe('lookups', () => {
		it('excludes every version of a whole-node entry, and its generated tool variants', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(true);
			expect(service.isNodeExcluded('n8n-nodes-base.gitTool')).toBe(true);
			expect(service.isNodeExcluded('n8n-nodes-base.gitHitlTool')).toBe(true);
			expect(service.isVersionExcluded('n8n-nodes-base.git', 1)).toBe(true);
			expect(service.isNodeExcluded('n8n-nodes-base.github')).toBe(false);
		});

		it('excludes only the named version of a version entry', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(false);
			expect(service.isVersionExcluded('n8n-nodes-base.git', 1)).toBe(true);
			expect(service.isVersionExcluded('n8n-nodes-base.git', 1.1)).toBe(false);
		});

		it('excludes a version that stored workflow JSON holds as a string', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			expect(service.isVersionExcluded('n8n-nodes-base.git', '1' as unknown as number)).toBe(true);
		});

		it('returns the reason of a blocked node', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(false);
			expect(service.getBlockReason('n8n-nodes-base.git', 1)).toEqual(reason);
		});

		it('returns the reason of a blocked version that stored workflow JSON holds as a string', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'blocked', reason }]);

			expect(service.getBlockReason('n8n-nodes-base.git', '1' as unknown as number)).toEqual(
				reason,
			);
		});

		it('lets an excluded entry win over a blocked entry for the same node', async () => {
			await loadEntries([
				{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason },
				{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason },
			]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(true);
			expect(service.getBlockReason('n8n-nodes-base.git', 1)).toBeUndefined();
		});

		it('keeps the last entries of a source that fails to load', async () => {
			let fail = false;
			service.registerSource(
				source(async () => {
					if (fail) throw new Error('database is down');
					return [{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }];
				}),
			);

			await service.load();
			fail = true;
			await service.load();

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(true);
		});

		it('drops an entry when its source no longer returns it', async () => {
			let entries: SoftExcludeEntry[] = [
				{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason },
			];
			service.registerSource(source(async () => entries));

			await service.load();
			entries = [];
			await service.load();

			expect(service.getBlockReason('n8n-nodes-base.git', 1)).toBeUndefined();
		});
	});

	describe('N8N_OVERRIDE_SOFT_EXCLUDE', () => {
		const withOverride = (nodeTypes: string[]) => {
			const nodesConfig = new NodesConfig();
			nodesConfig.overrideSoftExclude = nodeTypes;
			const logger = mock<Logger>();
			service = new NodeSoftExcludeService(logger, nodesConfig);
			return logger;
		};

		it('keeps a listed node available, with its tool variants, when a source excludes it', async () => {
			withOverride(['n8n-nodes-base.git']);

			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(false);
			expect(service.isNodeExcluded('n8n-nodes-base.gitTool')).toBe(false);
			expect(service.isVersionExcluded('n8n-nodes-base.git', 1)).toBe(false);
			expect(applySoftExclude([description('n8n-nodes-base.git', 1)])).toEqual([
				description('n8n-nodes-base.git', 1),
			]);
		});

		it('does not block a listed node or one of its versions', async () => {
			withOverride(['n8n-nodes-base.git']);

			await loadEntries([
				{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason },
				{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason },
			]);

			expect(service.getBlockReason('n8n-nodes-base.git', 1.1)).toBeUndefined();
			expect(service.isVersionExcluded('n8n-nodes-base.git', 1)).toBe(false);
		});

		it('still applies the entries of the nodes that are not listed', async () => {
			withOverride(['n8n-nodes-base.httpRequest', 'n8n-nodes-base.git']);

			await loadEntries([
				{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason },
				{ nodeType: 'n8n-nodes-base.ssh', mode: 'excluded', reason },
			]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(false);
			expect(service.isNodeExcluded('n8n-nodes-base.ssh')).toBe(true);
		});

		it('tells whether N8N_OVERRIDE_SOFT_EXCLUDE keeps a node', () => {
			withOverride(['n8n-nodes-base.git']);

			expect(service.isSoftExcludeOverridden('n8n-nodes-base.git')).toBe(true);
			expect(service.isSoftExcludeOverridden('n8n-nodes-base.ssh')).toBe(false);
		});

		it('logs the nodes that N8N_OVERRIDE_SOFT_EXCLUDE keeps available', async () => {
			const logger = withOverride(['n8n-nodes-base.git']);

			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }]);

			expect(logger.info).toHaveBeenCalledWith(
				'N8N_OVERRIDE_SOFT_EXCLUDE keeps these nodes available, so they are not soft-excluded',
				{ nodeTypes: ['n8n-nodes-base.git'] },
			);
		});
	});

	describe('N8N_DEPRECATED_NODE_VERSIONS', () => {
		const withList = (entries: string[], blockDeprecated = true) => {
			const nodesConfig = new NodesConfig();
			nodesConfig.deprecatedNodeVersions = entries;
			nodesConfig.blockDeprecated = blockDeprecated;
			const logger = mock<Logger>();
			service = new NodeSoftExcludeService(logger, nodesConfig);
			return logger;
		};

		it('splits a description when the list names one of its versions', () => {
			const logger = withList(['x@1.1']);
			const input = Object.freeze(description('x', [1, 1.1, 1.2]));

			expect(service.markDeprecatedVersions([input])).toEqual([
				description('x', [1, 1.2]),
				{ ...description('x', [1.1]), deprecated: true },
			]);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('marks the whole description when the list names its only version', () => {
			withList(['x@1']);
			const input = Object.freeze(description('x', 1));

			expect(service.markDeprecatedVersions([input])).toEqual([
				{ ...description('x', 1), deprecated: true },
			]);
		});

		it('matches a node by its exact name', () => {
			withList(['x.agent@3']);

			expect(
				service.markDeprecatedVersions([
					description('x.agent', 3),
					description('x.agentTool', [2.2, 3]),
				]),
			).toEqual([
				{ ...description('x.agent', 3), deprecated: true },
				description('x.agentTool', [2.2, 3]),
			]);
		});

		it('reads the version as a number', () => {
			withList(['x@1.0']);

			// Stored workflow JSON can hold the version as a string.
			expect(service.isVersionDeprecatedByAdmin('x', '1' as unknown as number)).toBe(true);
		});

		it('does nothing when N8N_DEPRECATED_NODES_BLOCK is off', () => {
			withList(['x@1'], false);

			expect(service.markDeprecatedVersions([description('x', 1)])).toEqual([description('x', 1)]);
			expect(service.isVersionDeprecatedByAdmin('x', 1)).toBe(false);
		});

		it('ignores an entry without a version and applies the rest', () => {
			const logger = withList(['x', ' y@1 ']);

			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { entry: 'x' });
			expect(service.markDeprecatedVersions([description('y', 1)])).toEqual([
				{ ...description('y', 1), deprecated: true },
			]);
		});

		it('ignores the newest version of a node that has other versions', () => {
			const logger = withList(['x@1', 'x@2']);

			expect(service.markDeprecatedVersions([description('x', [1, 2, 3])])).toEqual([
				description('x', [3]),
				{ ...description('x', [1, 2]), deprecated: true },
			]);

			const loggerOfNewest = withList(['x@3']);
			expect(service.markDeprecatedVersions([description('x', [1, 2, 3])])).toEqual([
				description('x', [1, 2, 3]),
			]);
			expect(service.isVersionDeprecatedByAdmin('x', 3)).toBe(false);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(loggerOfNewest.warn).toHaveBeenCalledTimes(1);
			expect(loggerOfNewest.warn).toHaveBeenCalledWith(expect.any(String), { entry: 'x@3' });
		});

		it('ignores the default version when it is not the newest', () => {
			const logger = withList(['x@1']);
			const input = { ...description('x', [1, 1.1]), defaultVersion: 1 };

			expect(service.markDeprecatedVersions([input])).toEqual([input]);
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { entry: 'x@1' });
		});

		it('applies an ignored entry after a package update adds a newer version, and warns one time', () => {
			const logger = withList(['x@2']);

			expect(service.markDeprecatedVersions([description('x', [1, 2])])).toEqual([
				description('x', [1, 2]),
			]);
			expect(service.markDeprecatedVersions([description('x', [1, 2])])).toEqual([
				description('x', [1, 2]),
			]);
			expect(logger.warn).toHaveBeenCalledTimes(1);

			expect(service.markDeprecatedVersions([description('x', [1, 2, 3])])).toEqual([
				description('x', [1, 3]),
				{ ...description('x', [2]), deprecated: true },
			]);
			expect(service.isVersionDeprecatedByAdmin('x', 2)).toBe(true);
		});

		it('deprecates the whole node when the list names every version', () => {
			const logger = withList(['x@1', 'x@2']);

			expect(service.markDeprecatedVersions([description('x', [1, 2])])).toEqual([
				{ ...description('x', [1, 2]), deprecated: true },
			]);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('warns one time for an entry that no loaded node version matches', () => {
			const logger = withList(['x@9', 'x@1']);

			service.markDeprecatedVersions([description('x', 1)]);
			expect(service.markDeprecatedVersions([description('x', 1)])).toEqual([
				{ ...description('x', 1), deprecated: true },
			]);

			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { entry: 'x@9' });
		});
	});

	describe('removeExcludedVersions and markBlockedVersions', () => {
		it('removes the descriptions of an excluded node and its tool variant', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			const result = applySoftExclude([
				description('n8n-nodes-base.git', 1),
				description('n8n-nodes-base.gitTool', 1),
				description('n8n-nodes-base.set', 3),
			]);

			expect(result.map(({ name }) => name)).toEqual(['n8n-nodes-base.set']);
		});

		it('removes an excluded version from a description that covers several versions', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			const result = applySoftExclude([description('n8n-nodes-base.git', [1, 1.1])]);

			expect(result).toEqual([expect.objectContaining({ version: [1.1] })]);
		});

		it('removes a description whose only version is excluded', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			const result = applySoftExclude([
				description('n8n-nodes-base.git', 1),
				description('n8n-nodes-base.git', 2),
			]);

			expect(result).toEqual([expect.objectContaining({ version: 2 })]);
		});

		it('marks a blocked node as deprecated and hidden', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }]);

			const [result] = applySoftExclude([description('n8n-nodes-base.git', 1)]);

			expect(result).toEqual(expect.objectContaining({ deprecated: true, hidden: true }));
		});

		it('splits a description when only one of its versions is blocked', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'blocked', reason }]);

			const result = applySoftExclude([description('n8n-nodes-base.git', [1, 1.1])]);

			expect(result).toEqual([
				expect.objectContaining({ version: [1.1] }),
				expect.objectContaining({ version: [1], deprecated: true, hidden: true }),
			]);
			expect(result[0].deprecated).toBeUndefined();
		});

		it('returns the descriptions unchanged without entries', async () => {
			await loadEntries([]);
			const descriptions = [description('n8n-nodes-base.git', 1)];

			expect(applySoftExclude(descriptions)).toEqual(descriptions);
		});
	});

	describe('reload', () => {
		it('rebuilds the registry with the loaded entries, then releases the types again', async () => {
			const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
			Container.set(LoadNodesAndCredentials, loadNodesAndCredentials);
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			await service.reload();

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(true);
			expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalledTimes(1);
			expect(loadNodesAndCredentials.releaseTypes).toHaveBeenCalledTimes(1);
			expect(loadNodesAndCredentials.releaseTypes.mock.invocationCallOrder[0]).toBeGreaterThan(
				loadNodesAndCredentials.postProcessLoaders.mock.invocationCallOrder[0],
			);
		});

		it('keeps the entries of a reload that arrives while the startup load reads', async () => {
			Container.set(LoadNodesAndCredentials, mock<LoadNodesAndCredentials>());
			let finishStartupRead: (entries: SoftExcludeEntry[]) => void = () => {};
			const reads = [
				async () =>
					await new Promise<SoftExcludeEntry[]>((resolve) => (finishStartupRead = resolve)),
				async () => [{ nodeType: 'n8n-nodes-base.git', mode: 'excluded' as const, reason }],
			];
			service.registerSource(source(async () => await reads.shift()!()));

			const startup = service.load();
			const reload = service.reload();
			// The startup read finishes last, with the entries from before the reload.
			await new Promise((resolve) => setImmediate(resolve));
			finishStartupRead([]);
			await Promise.all([startup, reload]);

			expect(service.isNodeExcluded('n8n-nodes-base.git')).toBe(true);
		});
	});
});
