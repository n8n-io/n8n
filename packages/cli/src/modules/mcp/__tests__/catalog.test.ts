import { User } from '@n8n/db';
import { z } from 'zod';

import { Catalog } from '../catalog';
import { type Call, operation, OperationError } from '../operation';

describe('Catalog', () => {
	const call: Call = {
		user: new User(),
		ctx: {},
		scopes: ['tag:list', 'tag:read'],
		signal: new AbortController().signal,
	};
	const list = operation({
		name: 'list_tags',
		description: 'List tags.',
		risk: 'read',
		scope: 'tag:list',
		input: z.strictObject({ limit: z.number().default(20) }),
		run: async (_, { limit }) => limit,
	});

	it('rejects duplicate names across direct and routed operations', () => {
		expect(() => new Catalog([list, { ...list, direct: true }])).toThrow('list_tags');
	});

	it.each(['discover_operations', 'write_operation', 'ListTags', 'list__tags'])(
		'rejects reserved or invalid names: %s',
		(name) => {
			expect(() => new Catalog([{ ...list, name }])).toThrow(OperationError);
		},
	);

	it('lists a direct tool and checks access again before it runs', async () => {
		let enabled = true;
		const catalog = new Catalog([
			{ ...list, direct: true, enabled: () => enabled, scope: { allOf: ['tag:list', 'tag:read'] } },
		]);
		const limited: Call = { ...call, scopes: ['tag:list'] };
		const names = (caller: Call) => catalog.tools(caller).map((tool) => tool.name);

		expect(names(call)).toContain('list_tags');
		expect(names(call)).not.toContain('read_operation');
		await expect(catalog.execute(call, 'list_tags', {})).resolves.toBe(20);
		expect(names(limited)).not.toContain('list_tags');
		await expect(catalog.execute(limited, 'list_tags', {})).rejects.toThrow(OperationError);

		enabled = false;
		expect(names(call)).not.toContain('list_tags');
		await expect(catalog.execute(call, 'list_tags', {})).rejects.toThrow(OperationError);
	});

	it.each(['read', 'write', 'destructive', 'admin'] as const)(
		'only runs operations with risk %s through the corresponding tool',
		async (risk) => {
			const catalog = new Catalog([{ ...list, risk }]);
			const names = catalog.tools(call).map((tool) => tool.name);
			const request = { name: 'list_tags', input: { limit: 5 } };
			expect(names).toContain(`${risk}_operation`);
			expect(names).not.toContain('list_tags');
			await expect(catalog.execute(call, `${risk}_operation`, request)).resolves.toBe(5);
			await expect(catalog.execute(call, 'list_tags', {})).rejects.toThrow(OperationError);
			const wrongTool = risk === 'read' ? 'write_operation' : 'read_operation';
			await expect(catalog.execute(call, wrongTool, request)).rejects.toThrow(OperationError);
		},
	);

	it('limits domain counts and routes to available operations', async () => {
		const catalog = new Catalog([
			{ ...list, scope: { anyOf: ['tag:read', 'tag:create'] } },
			{ ...list, name: 'read_tag', direct: true },
			{ ...list, name: 'add_tag', risk: 'write', scope: 'tag:create' },
			{ ...list, name: 'edit_tag', risk: 'write', enabled: () => false },
			{ ...list, name: 'empty_scope', risk: 'write', scope: { allOf: [] } },
		]);

		expect(catalog.tools(call).map((tool) => tool.name)).toEqual([
			'read_tag',
			'discover_operations',
			'read_operation',
		]);
		await expect(catalog.execute(call, 'discover_operations', {})).resolves.toEqual({
			domains: { tag: 1 },
		});
		for (const name of ['add_tag', 'edit_tag', 'empty_scope', 'read_tag', 'unknown']) {
			const tool = name === 'read_tag' ? 'read_operation' : 'write_operation';
			await expect(catalog.execute(call, 'discover_operations', { name })).rejects.toThrow(
				'Operation not available.',
			);
			await expect(catalog.execute(call, tool, { name, input: {} })).rejects.toThrow(
				'Operation not available.',
			);
		}
	});

	it('requires the exact editor grant to discover and run an editor operation', async () => {
		const catalog = new Catalog([
			{ ...list, name: 'list_apps', scope: { editor: 'app:list' } },
			{ ...list, name: 'read_app', scope: { editor: 'app:read' } },
			list,
		]);
		const caller: Call = { ...call, scopes: [], editorScopes: ['app:list'] };
		const request = { name: 'list_apps', input: {} };

		await expect(catalog.execute(caller, 'discover_operations', {})).resolves.toEqual({
			domains: { app: 1 },
		});
		await expect(catalog.execute(caller, 'read_operation', request)).resolves.toBe(20);
		await expect(catalog.execute(call, 'read_operation', request)).rejects.toThrow(
			'Operation not available.',
		);
	});

	it('pages matching summaries and returns the schema for an exact name', async () => {
		const catalog = new Catalog([
			list,
			{ ...list, name: 'find_tags', description: 'Search labels.' },
			{ ...list, name: 'find_label', description: 'Search tags.' },
			{ ...list, name: 'other_tags', scope: 'workflow:list' },
		]);
		const discover = async (input: unknown) =>
			await catalog.execute(
				{ ...call, scopes: ['tag:list', 'workflow:list'] },
				'discover_operations',
				input,
			);
		const search = { query: 'TaGs', domain: 'tag', limit: 1, offset: 1 };

		await expect(discover(search)).resolves.toEqual({
			operations: [
				{ name: 'find_tags', description: 'Search labels.', risk: 'read', tool: 'read_operation' },
			],
			total: 3,
			nextOffset: 2,
		});
		await expect(discover({ ...search, offset: 2 })).resolves.toMatchObject({
			operations: [{ name: 'find_label' }],
		});
		await expect(discover({ name: 'find_tags' })).resolves.toMatchObject({
			tool: 'read_operation',
			inputSchema: { properties: { limit: { type: 'number' } } },
		});
		await expect(discover({ limit: 0 })).rejects.toThrow(OperationError);
	});
});
