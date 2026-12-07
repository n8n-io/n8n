import { ODataVersionHelper } from '../helpers/ODataVersionHelper';

describe('ODataVersionHelper', () => {
	describe('getVersionSpecificParams', () => {
		it('should map count to $count for V4', () => {
			const result = ODataVersionHelper.getVersionSpecificParams('v4', {
				count: true,
			});
			expect(result.$count).toBe(true);
			expect(result.count).toBeUndefined();
		});

		it('should map count to $inlinecount for V2', () => {
			const result = ODataVersionHelper.getVersionSpecificParams('v2', {
				count: true,
			});
			expect(result.$inlinecount).toBe('allpages');
			expect(result.count).toBeUndefined();
		});

		it('should map includeCount for V4', () => {
			const result = ODataVersionHelper.getVersionSpecificParams('v4', {
				includeCount: true,
			});
			expect(result.$count).toBe(true);
			expect(result.includeCount).toBeUndefined();
		});

		it('should map includeCount for V2', () => {
			const result = ODataVersionHelper.getVersionSpecificParams('v2', {
				includeCount: true,
			});
			expect(result.$inlinecount).toBe('allpages');
			expect(result.includeCount).toBeUndefined();
		});

		it('should preserve other parameters', () => {
			const result = ODataVersionHelper.getVersionSpecificParams('v4', {
				$filter: "Name eq 'Test'",
				$expand: 'items',
				count: true,
			});
			expect(result.$filter).toBe("Name eq 'Test'");
			expect(result.$expand).toBe('items');
			expect(result.$count).toBe(true);
		});
	});

	describe('getTotalCount', () => {
		it('should return V2 count from d.__count', () => {
			const response = { d: { results: [], __count: 42 } };
			expect(ODataVersionHelper.getTotalCount(response, 'v2')).toBe(42);
		});

		it('should return V4 count from @odata.count', () => {
			const response = { '@odata.count': 42, value: [] };
			expect(ODataVersionHelper.getTotalCount(response, 'v4')).toBe(42);
		});

		it('accepts numeric strings and rejects anything that is not a non-negative safe integer', () => {
			expect(ODataVersionHelper.getTotalCount({ d: { __count: ' 7 ' } }, 'v2')).toBe(7);
			for (const bad of [
				'42xyz',
				'-1',
				'1.5',
				'',
				-1,
				1.5,
				NaN,
				Infinity,
				Number.MAX_SAFE_INTEGER + 2,
				true,
				null,
			]) {
				expect(ODataVersionHelper.getTotalCount({ d: { __count: bad } }, 'v2')).toBeUndefined();
				expect(ODataVersionHelper.getTotalCount({ '@odata.count': bad }, 'v4')).toBeUndefined();
			}
		});

		it('should return undefined when no count present', () => {
			expect(ODataVersionHelper.getTotalCount({ d: { results: [] } }, 'v2')).toBeUndefined();
			expect(ODataVersionHelper.getTotalCount({ value: [] }, 'v4')).toBeUndefined();
		});
	});
});
