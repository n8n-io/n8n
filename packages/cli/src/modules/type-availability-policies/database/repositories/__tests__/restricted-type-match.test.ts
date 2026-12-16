import { keyProjectOutcomes, restrictedTypeMatch } from '../restricted-type-match';

const IN_USE = ['a', 'b', 'c', 'd'];

describe('keyProjectOutcomes', () => {
	it('keys a project that denies half the types in use by what it denies', () => {
		const keys = keyProjectOutcomes({
			shared: [],
			byProjects: [{ projectIds: ['p1', 'p2'], types: ['a', 'b'] }],
			typesInUse: IN_USE,
		});

		expect(keys).toEqual({
			exceptProjectIds: ['p1', 'p2'],
			deniedKeys: ['p1 a', 'p1 b', 'p2 a', 'p2 b'],
			allowlistProjectIds: [],
			allowedKeys: [],
		});
	});

	it('keys a project that denies more than half by what it allows', () => {
		const keys = keyProjectOutcomes({
			shared: [],
			byProjects: [{ projectIds: ['p1'], types: ['a', 'b', 'c'] }],
			typesInUse: IN_USE,
		});

		expect(keys).toEqual({
			exceptProjectIds: ['p1'],
			deniedKeys: [],
			allowlistProjectIds: ['p1'],
			allowedKeys: ['p1 d'],
		});
	});

	it('only exempts a project that denies nothing from the shared outcome', () => {
		const keys = keyProjectOutcomes({
			shared: ['a'],
			byProjects: [{ projectIds: ['opts-in'], types: [] }],
			typesInUse: IN_USE,
		});

		expect(keys).toEqual({
			exceptProjectIds: ['opts-in'],
			deniedKeys: [],
			allowlistProjectIds: [],
			allowedKeys: [],
		});
	});
});

describe('restrictedTypeMatch', () => {
	const nodeColumns = {
		isPostgres: true,
		projectColumn: 'restrictedNodeOwner.projectId',
		typeColumn: 'restrictedNode.dependencyKey',
		parameterPrefix: 'restrictedNode',
	};
	const restricted = {
		shared: ['a'],
		byProjects: [{ projectIds: ['p1'], types: ['b'] }],
		typesInUse: IN_USE,
	};

	it('binds each list as one parameter with the given prefix, whatever its length', () => {
		const { condition, parameters } = restrictedTypeMatch(restricted, nodeColumns);
		const manyProjects = restrictedTypeMatch(
			{
				...restricted,
				byProjects: [
					{ projectIds: Array.from({ length: 100_000 }, (_, i) => `p${i}`), types: ['b'] },
				],
			},
			nodeColumns,
		);

		expect(manyProjects.condition).toBe(condition);
		expect(Object.keys(manyProjects.parameters)).toEqual(Object.keys(parameters));
		expect(manyProjects.parameters.restrictedNodeExceptProjectIds).toHaveLength(100_000);
		expect(manyProjects.parameters.restrictedNodeDeniedKeys).toHaveLength(100_000);
		expect(parameters).toEqual({
			restrictedNodeShared: ['a'],
			restrictedNodeExceptProjectIds: ['p1'],
			restrictedNodeDeniedKeys: ['p1 b'],
			restrictedNodeAllowlistProjectIds: [],
			restrictedNodeAllowedKeys: [],
		});
	});

	it('binds JSON arrays on sqlite', () => {
		const { parameters } = restrictedTypeMatch(restricted, { ...nodeColumns, isPostgres: false });

		expect(parameters.restrictedNodeShared).toBe('["a"]');
	});

	it('judges the columns it is given', () => {
		const { condition } = restrictedTypeMatch(restricted, {
			...nodeColumns,
			projectColumn: 'restrictedCredentialOwner.projectId',
			typeColumn: 'restrictedCredentialEntity.type',
		});

		expect(condition).toContain(
			"(restrictedCredentialOwner.projectId || ' ' || restrictedCredentialEntity.type)",
		);
		expect(condition).not.toContain('restrictedNode.');
	});
});
