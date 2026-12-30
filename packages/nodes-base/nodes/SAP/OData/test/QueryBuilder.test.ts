import {
	normalizeODataOptions,
	buildODataQuery,
	parseMetadataForEntitySets,
	parseMetadataForCallables,
	parseMetadataForBoundOperations,
	metadataVersion,
} from '../helpers/QueryBuilder';

// A broken $metadata answer must not block the n8n process: unclosed comment
// markers make the comment strip quadratic, a long attribute text the
// attribute regex
const UNCLOSED_COMMENTS = '<!--'.repeat(120000);
const LONG_ATTRIBUTE_TEXT = `a="${'a'.repeat(100000)}`;

describe('QueryBuilder', () => {
	describe('normalizeODataOptions', () => {
		it('should add $ prefix to standard parameters', () => {
			const result = normalizeODataOptions({
				filter: "Name eq 'John'",
				select: 'Name,Age',
				top: 10,
			});
			expect(result).toEqual({
				$filter: "Name eq 'John'",
				$select: 'Name,Age',
				$top: 10,
			});
		});

		it('should keep existing $ prefix', () => {
			const result = normalizeODataOptions({
				$filter: "Name eq 'John'",
				$top: 5,
			});
			expect(result).toEqual({
				$filter: "Name eq 'John'",
				$top: 5,
			});
		});

		it('should skip null, undefined, and empty values', () => {
			const result = normalizeODataOptions({
				filter: "Name eq 'John'",
				select: '',
				top: null,
				skip: undefined,
			});
			expect(result).toEqual({
				$filter: "Name eq 'John'",
			});
		});
	});

	describe('buildODataQuery', () => {
		it('should build query with $select as comma-separated string', () => {
			const result = buildODataQuery({
				$select: ['Name', 'Age', 'City'] as any,
			});
			expect(result.$select).toBe('Name,Age,City');
		});

		it('should keep $select string as-is', () => {
			const result = buildODataQuery({ $select: 'Name,Age' });
			expect(result.$select).toBe('Name,Age');
		});

		it('should handle $expand as array', () => {
			const result = buildODataQuery({
				$expand: ['ToItems', 'ToPartner'] as any,
			});
			expect(result.$expand).toBe('ToItems,ToPartner');
		});

		it('should keep $expand string as-is', () => {
			const result = buildODataQuery({ $expand: 'ToItems' });
			expect(result.$expand).toBe('ToItems');
		});

		it('should pass through $top, $skip, $orderby', () => {
			const result = buildODataQuery({
				$top: 10,
				$skip: 20,
				$orderby: 'Name asc',
			});
			expect(result.$top).toBe(10);
			expect(result.$skip).toBe(20);
			expect(result.$orderby).toBe('Name asc');
		});

		it('should handle $count', () => {
			const result = buildODataQuery({ $count: true });
			expect(result.$count).toBe(true);
		});

		it('should handle $search and $apply', () => {
			const result = buildODataQuery({
				$search: 'laptop',
				$apply: 'groupby((Category))',
			});
			expect(result.$search).toBe('laptop');
			expect(result.$apply).toBe('groupby((Category))');
		});

		it('should normalize keys without $ prefix', () => {
			const result = buildODataQuery({
				expand: 'invoice,customer',
				top: 50,
			} as any);
			expect(result.$expand).toBe('invoice,customer');
			expect(result.$top).toBe(50);
		});

		it('should return empty object for empty options', () => {
			const result = buildODataQuery({});
			expect(result).toEqual({});
		});
	});

	describe('parseMetadataForEntitySets', () => {
		it('should extract EntitySet names from metadata XML', () => {
			const xml = `
				<EntityContainer>
					<EntitySet Name="Products" EntityType="Product"/>
					<EntitySet Name="Customers" EntityType="Customer"/>
					<EntitySet Name="Orders" EntityType="Order"/>
				</EntityContainer>
			`;
			const result = parseMetadataForEntitySets(xml);
			expect(result).toEqual(['Customers', 'Orders', 'Products']);
		});

		it('should return empty array for XML without EntitySets', () => {
			expect(parseMetadataForEntitySets('<Schema/>')).toEqual([]);
		});
	});

	describe('parseMetadataForCallables', () => {
		it('should extract FunctionImport names from metadata XML', () => {
			const xml = `
				<EntityContainer>
					<FunctionImport Name="GetStock" ReturnType="Collection(Product)"/>
					<FunctionImport Name="CalculatePrice" ReturnType="Decimal"/>
				</EntityContainer>
			`;
			const result = parseMetadataForCallables(xml).map((c) => c.name);
			expect(result).toEqual(['CalculatePrice', 'GetStock']);
		});

		it('should return empty array for XML without FunctionImports', () => {
			expect(parseMetadataForCallables('<Schema/>')).toEqual([]);
		});

		it('should stop stripping unclosed comment markers at the time limit', () => {
			expect(() => parseMetadataForCallables(`<EntityContainer>${UNCLOSED_COMMENTS}`)).toThrow(
				'Regular expression execution timed out',
			);
		});

		it('should skip a tag with a very long attribute text and read the others', () => {
			const xml = `
				<EntityContainer>
					<FunctionImport ${LONG_ATTRIBUTE_TEXT}/>
					<FunctionImport Name="GetStock" ReturnType="Decimal"/>
				</EntityContainer>
			`;
			const start = Date.now();
			expect(parseMetadataForCallables(xml).map((c) => c.name)).toEqual(['GetStock']);
			expect(Date.now() - start).toBeLessThan(1000);
		});
	});

	describe('parseMetadataForBoundOperations', () => {
		it('should stop stripping unclosed comment markers at the time limit', () => {
			expect(() =>
				parseMetadataForBoundOperations(`<Schema Namespace="A">${UNCLOSED_COMMENTS}`),
			).toThrow('Regular expression execution timed out');
		});
	});

	describe('metadataVersion', () => {
		it.each([
			[
				'<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">',
				'v2',
			],
			['<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">', 'v4'],
			['<Schema Namespace="A"/>', undefined],
		])('should read the version of %s', (xml, expected) => {
			expect(metadataVersion(xml)).toBe(expected);
		});

		// Many <Edmx openings without a closing > make the search quadratic
		it('should stop the search for the version at the time limit', () => {
			const start = Date.now();
			expect(() => metadataVersion('<Edmx '.repeat(80000))).toThrow(
				'Regular expression execution timed out',
			);
			expect(Date.now() - start).toBeLessThan(1000);
		});
	});
});

describe('buildODataQuery paging values and node-owned options', () => {
	it.each([
		['$top', { $top: 0 }, { $top: 0 }],
		['$skip', { $skip: 0 }, { $skip: 0 }],
		['top without prefix', { top: 0 }, { $top: 0 }],
	])('keeps 0 as %s', (_, options, expected) => {
		expect(buildODataQuery(options as never)).toEqual(expected);
	});

	it('drops empty paging values', () => {
		expect(buildODataQuery({ top: '', skip: null } as never)).toEqual({});
	});

	it('does not take $format, $inlinecount or $skiptoken from the options', () => {
		const query = buildODataQuery({
			format: 'xml',
			inlinecount: 'allpages',
			skiptoken: 'X',
			$format: 'atom',
			$inlinecount: 'allpages',
			$skiptoken: 'Y',
			$filter: "Name eq 'A'",
		} as never);

		expect(query).toEqual({ $filter: "Name eq 'A'" });
	});
});
