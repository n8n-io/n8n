import {
	convertSapDate,
	convertSapTime,
	convertValue,
	convertDataTypes,
	removeMetadata,
	unwrapNavigationProperties,
} from '../helpers/TypeConverter';

describe('TypeConverter', () => {
	describe('convertSapDate', () => {
		it('should convert SAP date format to ISO string', () => {
			const result = convertSapDate('/Date(1507248000000)/');
			expect(result).toBe('2017-10-06T00:00:00.000Z');
		});

		it('should handle SAP date with timezone offset', () => {
			const result = convertSapDate('/Date(1507248000000+0000)/');
			expect(result).toBe('2017-10-06T00:00:00.000Z');
		});

		it('should return null for invalid format', () => {
			expect(convertSapDate('2017-10-06')).toBeNull();
			expect(convertSapDate('')).toBeNull();
			expect(convertSapDate(null as any)).toBeNull();
		});

		it('should convert negative timestamps (pre-1970 dates)', () => {
			expect(convertSapDate('/Date(-86400000)/')).toBe('1969-12-31T00:00:00.000Z');
			expect(convertSapDate('/Date(-1)/')).toBe('1969-12-31T23:59:59.999Z');
		});

		it('should convert negative timestamps with timezone offset', () => {
			expect(convertSapDate('/Date(-86400000+0100)/')).toBe('1969-12-31T00:00:00.000Z');
		});
	});

	describe('convertSapTime', () => {
		it('should convert full ISO duration to HH:MM:SS', () => {
			expect(convertSapTime('PT14H30M00S')).toBe('14:30:00');
		});

		it('should handle hours and minutes only', () => {
			expect(convertSapTime('PT2H30M')).toBe('02:30:00');
		});

		it('should handle minutes only', () => {
			expect(convertSapTime('PT5M')).toBe('00:05:00');
		});

		it('should handle seconds only', () => {
			expect(convertSapTime('PT30S')).toBe('00:00:30');
		});

		it('should handle hours only', () => {
			expect(convertSapTime('PT2H')).toBe('02:00:00');
		});

		it('keeps fractional seconds as delivered', () => {
			expect(convertSapTime('PT09H15M00.123S')).toBe('09:15:00.123');
			expect(convertSapTime('PT9H15M0.5S')).toBe('09:15:00.5');
			expect(convertSapTime('PT0.1234567S')).toBe('00:00:00.1234567');
			expect(convertSapTime('PT09H15M00.000S')).toBe('09:15:00.000');
			expect(convertSapTime('PT59.999S')).toBe('00:00:59.999');
		});

		it('should return null for invalid time values', () => {
			expect(convertSapTime('PT25H')).toBeNull();
			expect(convertSapTime('PT60.5S')).toBeNull();
			expect(convertSapTime('PT60M')).toBeNull();
			expect(convertSapTime('')).toBeNull();
			expect(convertSapTime('invalid')).toBeNull();
		});
	});

	describe('convertValue', () => {
		it('should convert SAP dates in strings', () => {
			expect(convertValue('/Date(1507248000000)/')).toBe('2017-10-06T00:00:00.000Z');
		});

		it('should convert SAP time strings', () => {
			expect(convertValue('PT14H30M00S')).toBe('14:30:00');
		});

		it('leaves numeric strings unchanged without a declared type', () => {
			expect(convertValue('175.50')).toBe('175.50');
			expect(convertValue('0')).toBe('0');
			expect(convertValue('9170.00')).toBe('9170.00');
		});

		it('should not convert non-numeric strings', () => {
			expect(convertValue('Hello')).toBe('Hello');
			expect(convertValue('2017-10-06')).toBe('2017-10-06');
		});

		it('keeps integer strings as strings without a declared type', () => {
			expect(convertValue('9007199254740991')).toBe('9007199254740991');
			expect(convertValue('9007199254740993')).toBe('9007199254740993');
			expect(convertValue('9223372036854775807')).toBe('9223372036854775807');
			expect(convertValue('-9223372036854775808')).toBe('-9223372036854775808');
		});

		it('should keep decimal strings that lose precision as strings', () => {
			expect(convertValue('12345678901234567.89')).toBe('12345678901234567.89');
		});

		it('keeps trailing-zero decimals as strings without a declared type', () => {
			expect(convertValue('1.50')).toBe('1.50');
			expect(convertValue('100.00')).toBe('100.00');
		});

		it('should preserve leading-zero document numbers', () => {
			expect(convertValue('0000012345')).toBe('0000012345');
		});

		it('should handle null and undefined', () => {
			expect(convertValue(null)).toBeNull();
			expect(convertValue(undefined)).toBeUndefined();
		});

		it('should preserve booleans and numbers', () => {
			expect(convertValue(true)).toBe(true);
			expect(convertValue(42)).toBe(42);
		});

		it('should recursively convert arrays', () => {
			const result = convertValue(['/Date(1507248000000)/', '175.50', 'text']);
			expect(result).toEqual(['2017-10-06T00:00:00.000Z', '175.50', 'text']);
		});

		it('should recursively convert objects', () => {
			const result = convertValue({
				Amount: '175.50',
				Date: '/Date(1507248000000)/',
				Name: 'Acme',
			});
			// Numeric strings need a declared type (convertTyped); dates convert by format
			expect(result).toEqual({
				Amount: '175.50',
				Date: '2017-10-06T00:00:00.000Z',
				Name: 'Acme',
			});
		});

		it('should preserve __metadata and __deferred as-is', () => {
			const result = convertValue({
				Name: 'Test',
				__metadata: { uri: '/some/path', type: 'Entity' },
				__deferred: { uri: '/lazy/load' },
			});
			expect((result as any).__metadata).toEqual({ uri: '/some/path', type: 'Entity' });
			expect((result as any).__deferred).toEqual({ uri: '/lazy/load' });
		});

		it('should handle nested expanded navigation properties', () => {
			const result = convertValue({
				OrderID: '100',
				Items: [
					{ MaterialID: 'MAT-001', Amount: '50.00' },
					{ MaterialID: 'MAT-002', Amount: '25.00' },
				],
			});
			expect(result).toEqual({
				OrderID: '100',
				Items: [
					{ MaterialID: 'MAT-001', Amount: '50.00' },
					{ MaterialID: 'MAT-002', Amount: '25.00' },
				],
			});
		});
	});

	describe('convertDataTypes', () => {
		it('should be an alias for convertValue', () => {
			const input = { Amount: '175.50' };
			expect(convertDataTypes(input)).toEqual(convertValue(input));
		});
	});

	describe('removeMetadata', () => {
		it('should remove __metadata from objects', () => {
			const result = removeMetadata({
				Name: 'Test',
				__metadata: { uri: '/path', type: 'Type' },
			});
			expect(result).toEqual({ Name: 'Test' });
			expect((result as any).__metadata).toBeUndefined();
		});

		it('should remove __deferred from objects', () => {
			const result = removeMetadata({
				Name: 'Test',
				__deferred: { uri: '/lazy' },
			});
			expect(result).toEqual({ Name: 'Test' });
		});

		it('should drop navigation properties that were not expanded', () => {
			const result = removeMetadata({
				__metadata: { uri: '/Products(1)', type: 'ODataDemo.Product' },
				ID: 1,
				Name: 'Bread',
				Category: { __deferred: { uri: '/Products(1)/Category' } },
				Supplier: { __deferred: { uri: '/Products(1)/Supplier' } },
			});
			expect(result).toEqual({ ID: 1, Name: 'Bread' });
		});

		it('should recursively clean nested objects', () => {
			const result = removeMetadata({
				OrderID: '100',
				Items: {
					results: [
						{ MaterialID: 'A', __metadata: { uri: '...' } },
						{ MaterialID: 'B', __metadata: { uri: '...' } },
					],
				},
			});
			expect((result as any).Items.results[0].__metadata).toBeUndefined();
			expect((result as any).Items.results[0].MaterialID).toBe('A');
		});

		it('should handle null and undefined', () => {
			expect(removeMetadata(null)).toBeNull();
			expect(removeMetadata(undefined)).toBeUndefined();
		});

		it('should handle arrays', () => {
			const result = removeMetadata([
				{ Name: 'A', __metadata: {} },
				{ Name: 'B', __metadata: {} },
			]);
			expect(result).toEqual([{ Name: 'A' }, { Name: 'B' }]);
		});

		it('should preserve expanded navigation properties', () => {
			const result = removeMetadata({
				ID: '1',
				invoice: { ID: 'INV-1', amount: 100 },
				customer: { ID: 'CUST-1', name: 'Acme' },
			});
			expect((result as any).invoice).toEqual({ ID: 'INV-1', amount: 100 });
			expect((result as any).customer).toEqual({ ID: 'CUST-1', name: 'Acme' });
		});
	});

	describe('removeMetadata keeps the ETag of a returned entity', () => {
		it('keeps only the etag of a V2 entity', () => {
			const entity = {
				OrderID: '1',
				__metadata: {
					uri: '/Orders(1)',
					type: 'Order',
					etag: 'W/"datetime\'2024-01-15T10%3A30%3A00\'"',
				},
			};
			expect(removeMetadata(entity)).toEqual({
				OrderID: '1',
				__metadata: { etag: 'W/"datetime\'2024-01-15T10%3A30%3A00\'"' },
			});
		});

		it('keeps @odata.etag of a V4 entity and removes the other annotations', () => {
			const entity = {
				'@odata.context': '$metadata#Orders/$entity',
				'@odata.etag': 'W/"abc"',
				'@odata.id': 'Orders(1)',
				OrderID: 1,
			};
			expect(removeMetadata(entity)).toEqual({ '@odata.etag': 'W/"abc"', OrderID: 1 });
		});

		it('keeps the ETag of each entity in a list', () => {
			const rows = [
				{ ID: 1, '@odata.etag': 'W/"a"' },
				{ ID: 2, __metadata: { uri: 'x', etag: 'W/"b"' } },
				{ ID: 3, __metadata: { uri: 'x' } },
			];
			expect(removeMetadata(rows)).toEqual([
				{ ID: 1, '@odata.etag': 'W/"a"' },
				{ ID: 2, __metadata: { etag: 'W/"b"' } },
				{ ID: 3 },
			]);
		});

		it('removes all metadata of expanded navigation objects', () => {
			const entity = {
				ID: 1,
				'@odata.etag': 'W/"a"',
				to_Item: { Pos: 10, '@odata.etag': 'W/"i"', __metadata: { etag: 'W/"i"' } },
				to_Items: [{ Pos: 20, '@odata.etag': 'W/"j"' }],
			};
			expect(removeMetadata(entity)).toEqual({
				ID: 1,
				'@odata.etag': 'W/"a"',
				to_Item: { Pos: 10 },
				to_Items: [{ Pos: 20 }],
			});
		});

		it.each([{ etag: '' }, { etag: 5 }, null, 'text'])(
			'leaves no __metadata for the value %j',
			(metadata) => {
				expect(removeMetadata({ ID: 1, __metadata: metadata, '@odata.etag': '' })).toEqual({
					ID: 1,
				});
			},
		);
	});

	describe('unwrapNavigationProperties', () => {
		it('should unwrap V2 navigation property wrapper', () => {
			const result = unwrapNavigationProperties({
				OrderID: '500',
				to_Items: { results: [{ ItemNumber: '10' }, { ItemNumber: '20' }] },
			});
			expect(result).toEqual({
				OrderID: '500',
				to_Items: [{ ItemNumber: '10' }, { ItemNumber: '20' }],
			});
		});

		it('moves __count next to the array in the V4 form', () => {
			const result = unwrapNavigationProperties({
				to_Items: { results: [{ A: 1 }], __count: '1' },
			});
			expect(result).toEqual({ to_Items: [{ A: 1 }], 'to_Items@odata.count': 1 });
		});

		it('keeps the continuation link of a paged expanded collection', () => {
			const next = 'https://sap.example.com/odata/Rows(1)/to_Items?$skiptoken=second';
			const result = unwrapNavigationProperties({
				ID: 1,
				to_Items: { results: [{ ID: 2 }], __count: '2', __next: next },
			});
			expect(result).toEqual({
				ID: 1,
				to_Items: [{ ID: 2 }],
				'to_Items@odata.count': 2,
				'to_Items@odata.nextLink': next,
			});
		});

		it('keeps a non-numeric __count as delivered and ignores a non-string __next', () => {
			const result = unwrapNavigationProperties({
				to_Items: { results: [], __count: 'many', __next: { uri: 'x' } },
			});
			expect(result).toEqual({ to_Items: [], 'to_Items@odata.count': 'many' });
		});

		it('keeps the link of a nested paged collection', () => {
			const result = unwrapNavigationProperties({
				to_Items: {
					results: [{ ID: 1, to_Sub: { results: [{ S: 'A' }], __next: 'n' } }],
				},
			});
			expect(result).toEqual({
				to_Items: [{ ID: 1, to_Sub: [{ S: 'A' }], 'to_Sub@odata.nextLink': 'n' }],
			});
		});

		it('should not modify V4 arrays (no wrapper)', () => {
			const input = { Items: [{ A: 1 }, { A: 2 }] };
			const result = unwrapNavigationProperties(input);
			expect(result).toEqual(input);
		});

		it('should unwrap nested navigation properties', () => {
			const result = unwrapNavigationProperties({
				to_Items: {
					results: [{ ItemNumber: '10', to_SubItems: { results: [{ Sub: 'A' }] } }],
				},
			});
			expect(result).toEqual({
				to_Items: [{ ItemNumber: '10', to_SubItems: [{ Sub: 'A' }] }],
			});
		});

		it('should not unwrap objects where results is not an array', () => {
			const input = { query: { results: 'success', count: 5 } };
			const result = unwrapNavigationProperties(input);
			expect(result).toEqual(input);
		});

		it('should handle null and undefined', () => {
			expect(unwrapNavigationProperties(null)).toBeNull();
			expect(unwrapNavigationProperties(undefined)).toBeUndefined();
		});

		it('should unwrap empty results array', () => {
			const result = unwrapNavigationProperties({
				to_Items: { results: [] },
			});
			expect(result).toEqual({ to_Items: [] });
		});
	});
});
