import { setupN8nV2Harness, testData } from './helpers';

const skill = {
	name: 'Release notes',
	description: 'Writes release notes',
	instructions: 'Use short sentences.',
	references: [],
	availableToAssistant: false,
	availableToMCP: false,
	skillHash: 'hash1',
};

const parameters = {
	resource: 'skill',
	operation: 'updateSkill',
	skillId: 'skill1',
	name: skill.name,
	description: skill.description,
	instructions: skill.instructions,
	skillHash: skill.skillHash,
};

describe('N8nV2 skill operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send a null project ID on create when the Project ID option is empty',
			{
				resource: 'skill',
				operation: 'createSkill',
				name: skill.name,
				description: skill.description,
				instructions: skill.instructions,
				scope: 'instance',
				options: { projectId: '' },
			},
			[
				{
					method: 'post',
					path: '/skills',
					requestBody: {
						name: skill.name,
						description: skill.description,
						instructions: skill.instructions,
						scope: 'instance',
						projectId: null,
					},
					statusCode: 201,
					responseBody: { id: 'skill1', scope: 'instance', projectId: null },
				},
			],
			[{ id: 'skill1', scope: 'instance', projectId: null }],
		),
	);

	harness.setupTest(
		testData(
			'should send a null project ID when Project ID is empty',
			{ ...parameters, scope: 'instance' },
			[
				{
					method: 'put',
					path: '/skills/skill1',
					requestBody: { ...skill, scope: 'instance', projectId: null },
					statusCode: 200,
					responseBody: { id: 'skill1', scope: 'instance', projectId: null },
				},
			],
			[{ id: 'skill1', scope: 'instance', projectId: null }],
		),
	);

	harness.setupTest(
		testData(
			'should send the project ID when Project ID is set',
			{ ...parameters, scope: 'project', projectId: 'project1' },
			[
				{
					method: 'put',
					path: '/skills/skill1',
					requestBody: { ...skill, scope: 'project', projectId: 'project1' },
					statusCode: 200,
					responseBody: { id: 'skill1', scope: 'project', projectId: 'project1' },
				},
			],
			[{ id: 'skill1', scope: 'project', projectId: 'project1' }],
		),
	);
});
