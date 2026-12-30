import { archive, create, defineResource, getMany, getOne, remove, update } from '../engine';
import {
	INITIATIVE,
	LEAD,
	PROJECT,
	description,
	locator,
	multiSelect,
	name,
	options,
	required,
	targetDate,
	text,
} from '../properties';

// Linear replaced the `state` string of projects with a configurable status
const status = {
	...locator('Status', 'statusId', 'getProjectStatuses'),
	description:
		'A workspace can limit a status to some teams. Choose a status that is available to the team that leads the project.',
};

export const project = defineResource({
	displayName: 'Project',
	value: 'project',
	fields: `id name description url targetDate createdAt updatedAt
		status { id name type }
		lead { id displayName email }`,
	id: PROJECT,
	defaultOperation: 'create',
	operations: {
		// projectArchive is deprecated. projectDelete moves the project to the trash.
		create: create({
			required: [required(name), required(multiSelect('Team Names or IDs', 'teamIds', 'getTeams'))],
			optional: [description, LEAD, status, targetDate],
		}),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [description, LEAD, name, status, targetDate] }),
	},
});

export const projectMilestone = defineResource({
	displayName: 'Project Milestone',
	value: 'projectMilestone',
	fields: 'id name description targetDate sortOrder createdAt updatedAt project { id name }',
	id: locator('Project Milestone', 'projectMilestoneId'),
	defaultOperation: 'getAll',
	operations: {
		create: create({ required: [PROJECT, required(name)], optional: [description, targetDate] }),
		delete: remove(),
		get: getOne(),
		getAll: getMany({ parent: PROJECT }),
		update: update({ optional: [description, name, targetDate] }),
	},
});

const health = options(
	'Health',
	'health',
	[
		{ name: 'On Track', value: 'onTrack' },
		{ name: 'At Risk', value: 'atRisk' },
		{ name: 'Off Track', value: 'offTrack' },
	],
	'onTrack',
);
const body = text('Body', 'body', { description: 'The content of the update in Markdown' });

export const projectUpdate = defineResource({
	displayName: 'Project Update',
	value: 'projectUpdate',
	fields: `id body health url createdAt updatedAt
		project { id name }
		user { id displayName }`,
	id: locator('Project Update', 'projectUpdateId'),
	defaultOperation: 'getAll',
	operations: {
		// projectUpdateDelete is deprecated and only archives
		archive: archive(),
		create: create({ required: [PROJECT, required(body)], optional: [health] }),
		get: getOne(),
		getAll: getMany({ parent: PROJECT }),
		update: update({ optional: [body, health] }),
	},
});

export const initiative = defineResource({
	displayName: 'Initiative',
	value: 'initiative',
	fields: 'id name description status targetDate color icon createdAt updatedAt',
	id: INITIATIVE,
	defaultOperation: 'getAll',
	operations: {
		archive: archive(),
		create: create({ required: [required(name)], optional: [description, targetDate] }),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [description, name, targetDate] }),
	},
});
