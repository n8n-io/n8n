import type { INodeProperties } from 'n8n-workflow';

import {
	archive,
	create,
	defineResource,
	getMany,
	getOne,
	graphql,
	remove,
	update,
} from '../engine';
import {
	CYCLE,
	INITIATIVE,
	ISSUE,
	PROJECT,
	TEAM,
	USER,
	color,
	dateTime,
	description,
	locator,
	name,
	required,
	string,
	targetDate,
	text,
} from '../properties';

const USER_FIELDS = 'id name displayName email avatarUrl active admin createdAt updatedAt';

export const user = defineResource({
	displayName: 'User',
	value: 'user',
	fields: USER_FIELDS,
	id: USER,
	defaultOperation: 'getCurrent',
	operations: {
		get: getOne(),
		getAll: getMany(),
		getCurrent: {
			name: 'Get Current',
			action: 'Get the current user',
			properties: [],
			async execute() {
				return await graphql(this, `query Viewer { viewer { ${USER_FIELDS} } }`, {}, 'viewer');
			},
		},
	},
});

export const team = defineResource({
	displayName: 'Team',
	value: 'team',
	fields: 'id name key description color timezone createdAt updatedAt',
	id: TEAM,
	defaultOperation: 'getAll',
	operations: { get: getOne(), getAll: getMany() },
});

export const teamMembership = defineResource({
	displayName: 'Team Membership',
	value: 'teamMembership',
	fields: `id owner sortOrder createdAt
		team { id name }
		user { id name displayName email }`,
	id: locator('Team Membership', 'teamMembershipId'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			name: 'Add Member',
			action: 'Add a member to a team',
			required: [TEAM, USER],
		}),
		delete: remove({ name: 'Remove Member', action: 'Remove a member from a team' }),
		getAll: getMany({ parent: TEAM, connection: 'memberships' }),
	},
});

export const workflowState = defineResource({
	displayName: 'Workflow State',
	value: 'workflowState',
	fields: 'id name type color description position createdAt updatedAt team { id name }',
	id: locator('Workflow State', 'workflowStateId', 'getStates'),
	defaultOperation: 'getAll',
	operations: {
		get: getOne(),
		getAll: getMany({ filters: { type: 'WorkflowStateFilter', fields: [TEAM] } }),
	},
});

const startsAt = dateTime('Start Date', 'startsAt');
const endsAt = dateTime('End Date', 'endsAt');

export const cycle = defineResource({
	displayName: 'Cycle',
	value: 'cycle',
	fields: 'id name number startsAt endsAt archivedAt createdAt updatedAt team { id name }',
	id: CYCLE,
	defaultOperation: 'getAll',
	operations: {
		// Linear has no cycleDelete mutation, and it makes cycles from the team's cycle settings
		archive: archive(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [endsAt, name, startsAt] }),
	},
});

export const label = defineResource({
	displayName: 'Label',
	value: 'label',
	entity: 'issueLabel',
	fields: 'id name color description createdAt updatedAt team { id name }',
	id: locator('Label', 'labelId', 'getLabels'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [
				required(name),
				{
					...TEAM,
					required: false,
					description: 'The team of the label. Leave empty to create a workspace label.',
				},
			],
			optional: [color('Color', 'color'), string('Description', 'description')],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({
			optional: [color('Color', 'color'), string('Description', 'description'), name],
		}),
	},
});

export const view = defineResource({
	displayName: 'View',
	value: 'view',
	entity: 'customView',
	fields: 'id name description icon color shared createdAt updatedAt',
	id: locator('View', 'viewId', 'getViews'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [required(name)],
			optional: [{ ...color('Color', 'color'), default: '' }, description, string('Icon', 'icon')],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [description, name] }),
	},
});

const version = string('Version', 'version', { description: 'The version, for example v1.2.3' });

export const release = defineResource({
	displayName: 'Release',
	value: 'release',
	fields: 'id name version startDate targetDate url updatedAt stage { id name }',
	id: locator('Release', 'releaseId', 'getReleases'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [required(name), locator('Pipeline', 'pipelineId', 'getReleasePipelines')],
			optional: [targetDate, version],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [name, targetDate, version] }),
	},
});

// Linear needs exactly one container for a document
const documentParent = (property: INodeProperties): INodeProperties => ({
	...property,
	description:
		'The container of the document. Set exactly one of Initiative, Issue, Project, or Team.',
});

export const document = defineResource({
	displayName: 'Document',
	value: 'document',
	fields: `id title content url createdAt updatedAt
		initiative { id name } issue { id identifier } project { id name } team { id name }`,
	id: locator('Document', 'documentId', 'getDocuments'),
	defaultOperation: 'getAll',
	operations: {
		create: create({
			required: [required(string('Title', 'title'))],
			optional: [
				text('Content', 'content', { description: 'The content in Markdown' }),
				...[INITIATIVE, ISSUE, PROJECT, TEAM].map(documentParent),
			],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [text('Content', 'content'), string('Title', 'title')] }),
	},
});
