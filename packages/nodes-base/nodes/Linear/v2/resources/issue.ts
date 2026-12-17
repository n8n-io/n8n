import {
	archive,
	create,
	defineResource,
	fetchAll,
	getMany,
	getOne,
	idFilter,
	paginationProperties,
	readLimit,
	remove,
	unarchive,
	update,
} from '../engine';
import {
	ASSIGNEE,
	CYCLE,
	ISSUE,
	PROJECT,
	RELATED_ISSUE,
	STATE,
	TEAM,
	date,
	locator,
	multiSelect,
	number,
	options,
	required,
	string,
	text,
} from '../properties';
// Linear limits a query to 10,000 complexity points. A connection without `first`
// counts as 50 records, so cap the labels and use a smaller page for issues: one issue
// costs about 43 points, so a page of 100 issues costs about 4,300.
export const ISSUE_FIELDS = `
	id identifier title description priority estimate number url dueDate
	archivedAt canceledAt completedAt createdAt updatedAt
	assignee { id displayName email }
	creator { id displayName }
	state { id name type }
	team { id name }
	labels(first: 25) { nodes { id name color } }
	cycle { id name }
	project { id name }
`;
const ISSUE_PAGE_SIZE = 100;

const priority = options(
	'Priority',
	'priority',
	[
		{ name: 'No Priority', value: 0 },
		{ name: 'Urgent', value: 1 },
		{ name: 'High', value: 2 },
		{ name: 'Medium', value: 3 },
		{ name: 'Low', value: 4 },
	],
	0,
);
const title = string('Title', 'title');

const issueFields = [
	ASSIGNEE,
	CYCLE,
	text('Description', 'description'),
	date('Due Date', 'dueDate'),
	number('Estimate', 'estimate', {
		description: 'The estimated complexity or points of the issue',
	}),
	multiSelect('Label Names or IDs', 'labelIds', 'getLabels'),
	string('Parent Issue ID', 'parentId', { description: 'The issue to nest this issue under' }),
	priority,
	PROJECT,
	string('Project Milestone ID', 'projectMilestoneId'),
	STATE,
	multiSelect('Subscriber Names or IDs', 'subscriberIds', 'getUsers'),
];

const query = required(
	string('Query', 'query', {
		description: 'Text to search for in the title, description, and identifier of issues',
	}),
);

export const issue = defineResource({
	displayName: 'Issue',
	value: 'issue',
	fields: ISSUE_FIELDS,
	id: ISSUE,
	defaultOperation: 'create',
	operations: {
		archive: archive(),
		create: create({ required: [TEAM, required(title)], optional: issueFields }),
		delete: remove(),
		get: getOne(),
		getAll: getMany({
			pageSize: ISSUE_PAGE_SIZE,
			filters: {
				type: 'IssueFilter',
				fields: [
					ASSIGNEE,
					CYCLE,
					{
						displayName: 'Label Name or ID',
						name: 'labelId',
						type: 'options',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
						typeOptions: { loadOptionsMethod: 'getLabels' },
						default: '',
					},
					priority,
					PROJECT,
					STATE,
					TEAM,
				],
				build: ({ labelId, priority: level, ...ids }) => ({
					...idFilter(ids),
					...(labelId ? { labels: { some: { id: { eq: labelId } } } } : {}),
					...(level !== undefined ? { priority: { eq: level } } : {}),
				}),
			},
		}),
		search: {
			name: 'Search',
			action: 'Search issues',
			properties: [query, ...paginationProperties],
			async execute(i) {
				const body = {
					query: `query Search($term: String!, $first: Int, $after: String) {
						searchIssues(term: $term, first: $first, after: $after) {
							nodes { ${ISSUE_FIELDS} }
							pageInfo { hasNextPage endCursor }
						}
					}`,
					variables: { term: this.getNodeParameter('query', i) as string },
				};
				return await fetchAll(this, 'searchIssues', body, readLimit(this, i), ISSUE_PAGE_SIZE);
			},
		},
		unarchive: unarchive(),
		update: update({ optional: [...issueFields, TEAM, title] }),
	},
});

const body = required(text('Body', 'body', { description: 'The comment in Markdown' }));

export const comment = defineResource({
	displayName: 'Comment',
	value: 'comment',
	fields: `id body url createdAt updatedAt
		user { id displayName email }
		issue { id identifier title }`,
	id: locator('Comment', 'commentId'),
	defaultOperation: 'create',
	operations: {
		create: create({
			required: [ISSUE, body],
			optional: [
				string('Parent Comment ID', 'parentId', { description: 'The comment to reply to' }),
			],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany({ parent: ISSUE }),
		update: update({ required: [body] }),
	},
});

export const attachment = defineResource({
	displayName: 'Attachment',
	value: 'attachment',
	fields: 'id url title subtitle createdAt updatedAt issue { id identifier title }',
	id: locator('Attachment', 'attachmentId'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [ISSUE, required(string('URL', 'url')), required(title)],
			optional: [string('Subtitle', 'subtitle')],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany({ parent: ISSUE }),
	},
});

export const issueRelation = defineResource({
	displayName: 'Issue Relation',
	value: 'issueRelation',
	fields: `id type createdAt
		issue { id identifier }
		relatedIssue { id identifier }`,
	id: locator('Issue Relation', 'issueRelationId'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [
				ISSUE,
				RELATED_ISSUE,
				options(
					'Type',
					'type',
					[
						{ name: 'Blocks', value: 'blocks' },
						{ name: 'Duplicate', value: 'duplicate' },
						{ name: 'Related', value: 'related' },
						{ name: 'Similar', value: 'similar' },
					],
					'related',
					{ description: 'How the issue relates to the related issue' },
				),
			],
		}),
		delete: remove(),
		getAll: getMany(),
	},
});
