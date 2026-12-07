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

		it('should skip nested meta.stats.at rather than a literal top-level meta.stats.at key', () => {
			const inputA: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 1 } },
						'meta.stats.at': 'paid',
					},
				},
			];
			const inputBSame: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 2 } },
						'meta.stats.at': 'paid',
					},
				},
			];
			const inputBDifferent: INodeExecutionData[] = [
				{
					json: {
						id: 1,
						meta: { stats: { at: 2 } },
						'meta.stats.at': 'pending',
					},
				},
			];

			const [, sameWhenLiteralMatches, differentWhenLiteralMatches] = findMatches(
				inputA,
				inputBSame,
				matchFields,
				v23Options,
			);
			expect(sameWhenLiteralMatches).toHaveLength(1);
			expect(differentWhenLiteralMatches).toHaveLength(0);

			const [, sameWhenLiteralDiffers, differentWhenLiteralDiffers] = findMatches(
				inputA,
				inputBDifferent,
				matchFields,
				v23Options,
			);
			expect(sameWhenLiteralDiffers).toHaveLength(0);
			expect(differentWhenLiteralDiffers).toHaveLength(1);
			expect(differentWhenLiteralDiffers[0].json.different).toEqual({
				meta: {
					inputA: { stats: {} },
					inputB: { stats: {} },
				},
				'meta.stats.at': {
					inputA: 'paid',
					inputB: 'pending',
				},
			});
			expect(differentWhenLiteralDiffers[0].json.skipped).toEqual({
				meta: {
					inputA: { stats: { at: 1 } },
					inputB: { stats: { at: 2 } },
				},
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
	});
});
