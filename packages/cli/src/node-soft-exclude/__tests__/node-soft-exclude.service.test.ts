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
			expect(service.applyToDescriptions([description('n8n-nodes-base.git', 1)])).toEqual([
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

	describe('applyToDescriptions', () => {
		it('removes the descriptions of an excluded node and its tool variant', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			const result = service.applyToDescriptions([
				description('n8n-nodes-base.git', 1),
				description('n8n-nodes-base.gitTool', 1),
				description('n8n-nodes-base.set', 3),
			]);

			expect(result.map(({ name }) => name)).toEqual(['n8n-nodes-base.set']);
		});

		it('removes an excluded version from a description that covers several versions', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			const result = service.applyToDescriptions([description('n8n-nodes-base.git', [1, 1.1])]);

			expect(result).toEqual([expect.objectContaining({ version: [1.1] })]);
		});

		it('removes a description whose only version is excluded', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'excluded', reason }]);

			const result = service.applyToDescriptions([
				description('n8n-nodes-base.git', 1),
				description('n8n-nodes-base.git', 2),
			]);

			expect(result).toEqual([expect.objectContaining({ version: 2 })]);
		});

		it('marks a blocked node as deprecated and hidden', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }]);

			const [result] = service.applyToDescriptions([description('n8n-nodes-base.git', 1)]);

			expect(result).toEqual(expect.objectContaining({ deprecated: true, hidden: true }));
		});

		it('splits a description when only one of its versions is blocked', async () => {
			await loadEntries([{ nodeType: 'n8n-nodes-base.git', version: 1, mode: 'blocked', reason }]);

			const result = service.applyToDescriptions([description('n8n-nodes-base.git', [1, 1.1])]);

			expect(result).toEqual([
				expect.objectContaining({ version: [1.1] }),
				expect.objectContaining({ version: [1], deprecated: true, hidden: true }),
			]);
			expect(result[0].deprecated).toBeUndefined();
		});

		it('returns the descriptions unchanged without entries', async () => {
			await loadEntries([]);
			const descriptions = [description('n8n-nodes-base.git', 1)];

			expect(service.applyToDescriptions(descriptions)).toEqual(descriptions);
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
