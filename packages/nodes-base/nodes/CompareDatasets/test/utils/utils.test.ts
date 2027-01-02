import type { INodeExecutionData } from 'n8n-workflow';

import { checkInput, findMatches } from '../../GenericFunctions';

describe('Test Compare Datasets Node utils', () => {
	it('test checkInput', () => {
		const input1 = [
			{ json: {} },
			{
				json: {
					name: 'Test',
					age: 30,
				},
			},
			{
				json: {
					name: 'Test2',
					age: 30,
				},
			},
		];

		expect(checkInput(input1).length).toEqual(2);

		const input2: INodeExecutionData[] = [{ json: {} }];

		expect(checkInput(input2).length).toEqual(0);

		const input3 = undefined;

		expect(checkInput(input3 as unknown as INodeExecutionData[]).length).toEqual(0);
	});

	describe('findMatches', () => {
		const matchFields = [{ field1: 'id', field2: 'id' }];
		const v23Options = {
			fuzzyCompare: true,
			disableDotNotation: false,
			resolve: 'includeBoth',
			skipFields: 'meta.stats.at',
			nodeVersion: 2.3,
		};

		it('should skip a nested path and preserve non-colliding sibling fields in Different output', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: {
							stats: { at: 1 },
							status: 'paid',
						},
					},
				},
			];
			const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

			const [inAOnly, same, different, inBOnly] = findMatches(
				inputA,
				inputB,
				matchFields,
				v23Options,
			);

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);

			expect(different[0].json.different).toEqual({
				meta: {
					inputA: {
						stats: {},
						status: 'paid',
					},
					inputB: null,
				},
			});
			expect(different[0].json.skipped).toEqual(
				expect.objectContaining({
					meta: expect.objectContaining({
						inputA: {
							stats: { at: 1 },
						},
					}),
				}),
			);
		});

		// Regression test for NODE-6887
		it('should exclude the nested path rather than a literal dotted sibling key when skipping meta.stats.at', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: {
							stats: { at: 1 },
							'stats.at': 'paid',
						},
					},
				},
			];
			const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

			const [inAOnly, same, different, inBOnly] = findMatches(
				inputA,
				inputB,
				matchFields,
				v23Options,
			);

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);

			expect(different[0].json.different).toEqual({
				meta: {
					inputA: {
						stats: {},
						'stats.at': 'paid',
					},
					inputB: null,
				},
			});
			expect(different[0].json.skipped).toEqual(
				expect.objectContaining({
					meta: expect.objectContaining({
						inputA: {
							stats: { at: 1 },
						},
					}),
				}),
			);
		});

		// Regression test for NODE-6887
		it('should exclude the nested path on both inputs while keeping literal dotted sibling keys in Different output', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: {
							stats: { at: 1 },
							'stats.at': 'paid',
						},
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: {
							stats: { at: 2 },
							'stats.at': 'pending',
						},
					},
				},
			];

			const [inAOnly, same, different, inBOnly] = findMatches(
				inputA,
				inputB,
				matchFields,
				v23Options,
			);

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);

			expect(different[0].json.different).toEqual({
				meta: {
					inputA: {
						stats: {},
						'stats.at': 'paid',
					},
					inputB: {
						stats: {},
						'stats.at': 'pending',
					},
				},
			});
			expect(different[0].json.skipped).toEqual({
				meta: {
					inputA: {
						stats: { at: 1 },
					},
					inputB: {
						stats: { at: 2 },
					},
				},
			});
		});

		it('should not match keys that only share a string prefix with a dotted skipField', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						met: 'primitive-prefix',
						metadata: { kept: true },
						'meta.stats': { at: 'dotted-prefix' },
						meta: {
							stats: { at: 1 },
							'stats.at': 'paid',
						},
					},
				},
			];
			const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

			const [inAOnly, same, different, inBOnly] = findMatches(
				inputA,
				inputB,
				matchFields,
				v23Options,
			);

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);

			expect(different[0].json.different).toEqual({
				met: { inputA: 'primitive-prefix', inputB: null },
				metadata: { inputA: { kept: true }, inputB: null },
				'meta.stats': { inputA: { at: 'dotted-prefix' }, inputB: null },
				meta: {
					inputA: {
						stats: {},
						'stats.at': 'paid',
					},
					inputB: null,
				},
			});
			expect(different[0].json.skipped).toEqual(
				expect.objectContaining({
					meta: expect.objectContaining({
						inputA: {
							stats: { at: 1 },
						},
					}),
				}),
			);
			expect(different[0].json.skipped).not.toHaveProperty('met');
			expect(different[0].json.skipped).not.toHaveProperty('metadata');
			expect(different[0].json.skipped).not.toHaveProperty(['meta.stats']);
		});

		it('should skip a flat top-level key that contains a dot when dot notation is enabled', () => {
			const inputA: INodeExecutionData[] = [{ json: { id: 1, 'address.city': 'Berlin' } }];
			const inputB: INodeExecutionData[] = [{ json: { id: 1, 'address.city': 'Munich' } }];

			const [inAOnly, same, different, inBOnly] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'address.city',
			});

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(1);
			expect(different).toHaveLength(0);
			expect(inBOnly).toHaveLength(0);
		});

		it('should report a skipped flat top-level dotted key under skipped when another field differs', () => {
			const inputA: INodeExecutionData[] = [
				{ json: { id: 1, 'address.city': 'Berlin', status: 'paid' } },
			];
			const inputB: INodeExecutionData[] = [
				{ json: { id: 1, 'address.city': 'Munich', status: 'pending' } },
			];

			const [inAOnly, same, different, inBOnly] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'address.city',
			});

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);
			expect(different[0].json.different).toEqual({
				status: { inputA: 'paid', inputB: 'pending' },
			});
			expect(different[0].json.skipped).toEqual({
				'address.city': { inputA: 'Berlin', inputB: 'Munich' },
			});
		});

		it('should skip a bracket skipField without a dot alongside a dotted skipField', () => {
			const inputA: INodeExecutionData[] = [{ json: { id: 1, tags: ['a'], meta: { x: 1 } } }];
			const inputB: INodeExecutionData[] = [{ json: { id: 1, tags: ['b'], meta: { x: 2 } } }];

			const [inAOnly, same, different, inBOnly] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'tags[0], meta.x',
			});

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(1);
			expect(different).toHaveLength(0);
			expect(inBOnly).toHaveLength(0);
		});

		it('should skip a literal bracket key alongside a dotted skipField', () => {
			const inputA: INodeExecutionData[] = [{ json: { id: 1, 'tags[0]': 'a', meta: { x: 1 } } }];
			const inputB: INodeExecutionData[] = [{ json: { id: 1, 'tags[0]': 'b', meta: { x: 2 } } }];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'tags[0], meta.x',
			});

			expect(same).toHaveLength(1);
			expect(different).toHaveLength(0);
		});

		it('should handle a non-dotted skipField alongside a dotted skipField when missing on one input', () => {
			const inputA: INodeExecutionData[] = [{ json: { id: 1, ignored: 'a', meta: { x: 1 } } }];
			const inputB: INodeExecutionData[] = [{ json: { id: 1, meta: { x: 2 } } }];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'ignored, meta.x',
			});

			expect(same).toHaveLength(1);
			expect(different).toHaveLength(0);
		});

		it('should report skipped and different keys when dot notation is disabled', () => {
			const inputA: INodeExecutionData[] = [{ json: { id: 1, ignored: 'a', status: 'paid' } }];
			const inputB: INodeExecutionData[] = [{ json: { id: 1, ignored: 'b', status: 'pending' } }];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				disableDotNotation: true,
				skipFields: 'ignored',
			});

			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				status: { inputA: 'paid', inputB: 'pending' },
			});
			expect(different[0].json.skipped).toEqual({
				ignored: { inputA: 'a', inputB: 'b' },
			});
		});

		it('should keep literal dotted sibling key when the skipped nested path does not exist', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: {
							'stats.at': 'paid',
						},
					},
				},
			];
			const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

			const [, , different] = findMatches(inputA, inputB, matchFields, v23Options);

			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				meta: {
					inputA: {
						'stats.at': 'paid',
					},
					inputB: null,
				},
			});
		});

		it('should keep nested differences in Different when both inputs have an own literal top-level key matching skipFields', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 1 } },
						'meta.stats.at': 'paid',
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 2 } },
						'meta.stats.at': 'paid',
					},
				},
			];

			const [inAOnly, same, different, inBOnly] = findMatches(
				inputA,
				inputB,
				matchFields,
				v23Options,
			);

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(inBOnly).toHaveLength(0);
			expect(different[0].json.same).toEqual({
				id: 1,
				'meta.stats.at': 'paid',
			});
			expect(different[0].json.different).toEqual({
				meta: {
					inputA: { stats: { at: 1 } },
					inputB: { stats: { at: 2 } },
				},
			});
			expect(different[0].json.skipped).toBeUndefined();
		});

		it('should skip only the own literal top-level key when both literal and nested paths differ', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 1 } },
						'meta.stats.at': 'paid',
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 2 } },
						'meta.stats.at': 'pending',
					},
				},
			];

			const [, same, different] = findMatches(inputA, inputB, matchFields, v23Options);

			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				meta: {
					inputA: { stats: { at: 1 } },
					inputB: { stats: { at: 2 } },
				},
			});
			expect(different[0].json.skipped).toEqual({
				'meta.stats.at': { inputA: 'paid', inputB: 'pending' },
			});
		});

		it('should route to Same when only one input has the own literal dotted skipField and nested values match', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						'a.b': 'flat',
						a: { b: 1 },
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						a: { b: 1 },
					},
				},
			];

			const [inAOnly, same, different, inBOnly] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'a.b',
			});

			expect(inAOnly).toHaveLength(0);
			expect(same).toHaveLength(1);
			expect(different).toHaveLength(0);
			expect(inBOnly).toHaveLength(0);
		});

		it('should keep nested differences on both sides when only one input has the own literal dotted skipField', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						'a.b': 'flat',
						a: { b: 1 },
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						a: { b: 2 },
					},
				},
			];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'a.b',
			});

			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				a: {
					inputA: { b: 1 },
					inputB: { b: 2 },
				},
			});
			expect(different[0].json.skipped).toEqual({
				'a.b': { inputA: 'flat', inputB: null },
			});
		});

		it('should not create a nested skipped entry when only input A has the literal dotted skipField and input B lacks both keys', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						'a.b': 'flat',
						a: { b: 1 },
					},
				},
			];
			const inputB: INodeExecutionData[] = [{ json: { id: 1 } }];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'a.b',
			});

			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				a: {
					inputA: { b: 1 },
					inputB: null,
				},
			});
			expect(different[0].json.skipped).toEqual({
				'a.b': { inputA: 'flat', inputB: null },
			});
		});

		it('should not fall through to nested paths when a literal dotted skipField is listed twice', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 1 } },
						'meta.stats.at': 'paid',
					},
				},
			];
			const inputB: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 2 } },
						'meta.stats.at': 'paid',
					},
				},
			];

			const [, same, different] = findMatches(inputA, inputB, matchFields, {
				...v23Options,
				skipFields: 'meta.stats.at, meta.stats.at',
			});

			expect(same).toHaveLength(0);
			expect(different).toHaveLength(1);
			expect(different[0].json.different).toEqual({
				meta: {
					inputA: { stats: { at: 1 } },
					inputB: { stats: { at: 2 } },
				},
			});
			expect(different[0].json.skipped).toBeUndefined();
		});
	});
});
