import {
	argBool,
	argInt,
	argStr,
	argStrings,
	type Doc,
	filterFields,
	filterIsNull,
	filterNestedEq,
	parseDocument,
	selectionHas,
	subSelection,
} from '../graphql-document';

const parse = (query: string, vars: Record<string, unknown> = {}) => {
	const doc = parseDocument(query, vars);
	if (!doc) throw new Error(`Cannot parse ${query}`);
	return doc;
};

describe('parseDocument', () => {
	it('reads one root field, its alias, arguments and selection, as the reference Gym does', () => {
		const doc = parse('query Q($f: Int) { list: issues(first: $f) { nodes { id } } }', { f: 3 });

		expect(doc).toMatchObject({ op: 'query', field: 'issues', alias: 'list', args: 'first: $f' });
		expect(subSelection(doc.selection, 'nodes').trim()).toBe('id');
	});

	it('reads a shorthand query, a mutation, comments and commas', () => {
		expect(parse('{ viewer { id } }')).toMatchObject({ op: 'query', field: 'viewer' });
		expect(
			parse('# a comment\nmutation M ($id: String!) {\n issueDelete(id: $id), { success } }'),
		).toMatchObject({ op: 'mutation', field: 'issueDelete', args: 'id: $id' });
	});

	it.each(['', '   ', 'subscription { x }', '{ }', '{ issue(id: "x" { id } }', '{ a { b '])(
		'refuses %j',
		(query) => {
			expect(parseDocument(query, {})).toBeUndefined();
		},
	);
});

describe('the selection', () => {
	it('names a field only at its top level, and an empty selection names each field', () => {
		expect(selectionHas(' id nodes { name } ', 'id')).toBe(true);
		expect(selectionHas(' nodes { id } ', 'id')).toBe(false);
		expect(selectionHas(' title(arg: "id") ', 'id')).toBe(false);
		expect(selectionHas('', 'anything')).toBe(true);
	});

	it('gives the selection of a field, after its arguments', () => {
		expect(subSelection('issue(first: 2) { id title }', 'issue').trim()).toBe('id title');
		expect(subSelection('success', 'issue')).toBe('');
		expect(subSelection('issue', 'issue')).toBe('');
	});
});

describe('the arguments', () => {
	const create = (vars: Record<string, unknown>) =>
		parse(
			'mutation ($t: String!, $p: Int, $a: Boolean) { issueCreate(input: { title: $t, priority: $p, archived: $a }) { success } }',
			vars,
		);

	it('reads a variable, a literal and a field of the input object', () => {
		const doc = create({ t: 'Fix login', p: 2, a: true });

		expect(argStr(doc, 'title', 256)).toBe('Fix login');
		expect(argInt(doc, 'priority')).toBe(2);
		expect(argBool(doc, 'archived')).toBe(true);
		const literal = parse(
			'{ issues(first: 5, includeArchived: true, after: "abc") { nodes { id } } }',
		);
		expect(argInt(literal, 'first')).toBe(5);
		expect(argBool(literal, 'includeArchived')).toBe(true);
		expect(argStr(literal, 'after', 64)).toBe('abc');
		expect(argStr(parse('{ issue(id: ENG_1) { id } }'), 'id', 64)).toBe('ENG_1');
	});

	it('reads a field of an input variable', () => {
		const doc = parse('mutation ($i: IssueCreateInput!) { issueCreate(input: $i) { success } }', {
			i: { title: 'From a variable', priority: 1 },
		});

		expect(argStr(doc, 'title', 256)).toBe('From a variable');
		expect(argInt(doc, 'priority')).toBe(1);
	});

	it('reads a list of strings from an input variable, a variable or a literal', () => {
		const labels = (value: string, vars: Record<string, unknown> = {}) =>
			argStrings(
				parse(`mutation { issueCreate(input: ${value}) { success } }`, vars),
				'labelIds',
				4,
			);

		expect(labels('$i', { i: { labelIds: ['a', 'b'] } })).toEqual(['a', 'b']);
		expect(labels('{ labelIds: $l }', { l: ['a'] })).toEqual(['a']);
		expect(labels('{ labelIds: ["a", $l "c"] }', { l: 'b' })).toEqual(['a', 'b', 'c']);
		expect(labels('{ labelIds: "a" }')).toEqual(['a']);
		expect(labels('{ labelIds: [] }')).toEqual([]);
		expect(labels('$i', { i: { labelIds: [5, 'too long'] } })).toEqual(['', '']);
		expect(labels('$i', { i: { labelIds: null } })).toBeUndefined();
		expect(labels('{ title: "x" }')).toBeUndefined();
	});

	it('reads a value of the wrong type, null, or longer than its buffer as absent', () => {
		const doc = create({ t: 'x'.repeat(257), p: 2.5, a: 'yes' });

		expect(argStr(doc, 'title', 256)).toBeUndefined();
		expect(argInt(doc, 'priority')).toBeUndefined();
		expect(argBool(doc, 'archived')).toBeUndefined();
		expect(argStr(create({ t: null }), 'title', 256)).toBeUndefined();
		expect(argStr(doc, 'missing', 256)).toBeUndefined();
		expect(argInt(parse('{ issues(first: "5") { id } }'), 'first')).toBeUndefined();
		expect(argBool(parse('{ issues(includeArchived: null) { id } }'), 'includeArchived')).toBe(
			undefined,
		);
	});
});

describe('the filter', () => {
	const query = 'query ($f: IssueFilter) { issues(filter: $f) { nodes { id } } }';
	const eq = (doc: Doc) => filterNestedEq(doc, 'team', 'key', 64);

	it('reads `eq` and `eqIgnoreCase` from a variable or from a literal', () => {
		expect(eq(parse(query, { f: { team: { key: { eq: 'ENG' } } } }))).toBe('ENG');
		expect(eq(parse(query, { f: { team: { key: { eqIgnoreCase: 'eng' } } } }))).toBe('eng');
		expect(eq(parse('{ issues(filter: { team: { key: { eq: "ENG" } } }) { nodes { id } } }'))).toBe(
			'ENG',
		);
		expect(eq(parse(query, { f: { team: { key: { neq: 'ENG' } } } }))).toBeUndefined();
		expect(eq(parse(query, { f: { team: 'ENG' } }))).toBeUndefined();
		expect(eq(parse(query))).toBeUndefined();
	});

	it('reads `eq` inside a variable that a literal filter holds, at any depth', () => {
		const nested = (literal: string, vars: Record<string, unknown>) =>
			eq(parse(`query { issues(filter: ${literal}) { nodes { id } } }`, vars));

		expect(nested('{ team: $t }', { t: { key: { eq: 'ENG' } } })).toBe('ENG');
		expect(nested('{ team: { key: $k } }', { k: { eqIgnoreCase: 'eng' } })).toBe('eng');
		expect(nested('{ team: { key: { eq: $v } } }', { v: 'ENG' })).toBe('ENG');
		expect(nested('{ team: $t }', { t: null })).toBeUndefined();
	});

	it('tells a null branch of the filter, from a literal, a variable or a missing variable', () => {
		const literal = parse(
			'query ($t: TeamFilter) { issues(filter: { team: null, state: $t }) { id } }',
		);

		expect(filterIsNull(literal, 'team')).toBe(true);
		expect(filterIsNull(literal, 'state')).toBe(true);
		expect(filterIsNull(parse(query, { f: { team: { key: null } } }), 'team', 'key')).toBe(true);
		expect(filterIsNull(parse(query, { f: { team: {} } }), 'team')).toBe(false);
		expect(filterIsNull(parse(query, { f: {} }), 'team')).toBe(false);
		expect(filterIsNull(parse(query))).toBe(true);
		expect(filterIsNull(parse('{ issues { nodes { id } } }'))).toBe(false);
	});

	it('lists the fields of the filter, at the top or at a path', () => {
		const variable = parse(query, { f: { team: { key: { eq: 'ENG' } }, labels: {}, state: 'x' } });

		expect(filterFields(variable)).toEqual(['team', 'labels', 'state']);
		expect(filterFields(variable, 'team')).toEqual(['key']);
		expect(filterFields(variable, 'team', 'key')).toEqual(['eq']);
		expect(filterFields(variable, 'state')).toBeUndefined();
		expect(filterFields(variable, 'nope', 'key')).toBeUndefined();
		const literal = parse(
			'query ($s: StateFilter) { issues(filter: { state: { type: { eq: "x" } }, team: $s }) { nodes { id } } }',
			{ s: { name: { eq: 'Engineering' } } },
		);
		expect(filterFields(literal)).toEqual(['state', 'team']);
		expect(filterFields(literal, 'state', 'type')).toEqual(['eq']);
		expect(filterFields(literal, 'team')).toEqual(['name']);
		// The walk goes on inside a variable that the literal holds.
		expect(filterFields(literal, 'team', 'name')).toEqual(['eq']);
		expect(filterFields(literal, 'team', 'nope')).toBeUndefined();
		expect(filterFields(literal, 'state', 'type', 'eq')).toBeUndefined();
		expect(filterFields(parse(query))).toBeUndefined();
	});
});
