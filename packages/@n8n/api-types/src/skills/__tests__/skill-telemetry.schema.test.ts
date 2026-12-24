import { CreateAgentSkillDto } from '../../agents/dto';
import { CreateSkillDto } from '../../agents/skills.schema';
import { ConnectSkillSourceDto, DiscoverSkillSourceDto } from '../skill-sources.schema';
import { optionalSkillTelemetry } from '../skill-telemetry.schema';

const skill = {
	name: 'writing',
	description: 'Write clearly.',
	instructions: 'Use short sentences.',
};
const target = { url: 'https://github.com/acme/skills', scope: 'instance' };
const attribution = {
	navigation_source: 'agent_picker_discover',
	flow_id: 'b23b6134-b7a7-4912-a635-6d38cbbe0ae8',
	add_entry_point: 'discover_detail',
	catalog_skill_id: 'n8n-workflow-lifecycle-official',
};

it.each([
	['Settings create', CreateSkillDto, { scope: 'instance', skill }],
	['Agent create', CreateAgentSkillDto, skill],
	['Discover source', DiscoverSkillSourceDto, target],
	['Connect source', ConnectSkillSourceDto, { ...target, skillKeys: ['writing'] }],
] as const)('accepts attribution on %s', (_name, schema, payload) => {
	expect(schema.parse({ ...payload, telemetry: attribution }).telemetry).toEqual(attribution);
});

it('retains only known attribution fields', () => {
	expect(optionalSkillTelemetry.parse({ ...attribution, private_text: 'ignored' })).toEqual(
		attribution,
	);
});

it.each([
	undefined,
	{ ...attribution, navigation_source: 'unknown' },
	{ ...attribution, flow_id: 'invalid' },
	{ ...attribution, catalog_skill_id: 'an-unlisted-skill' },
])('ignores missing or invalid attribution', (value) => {
	expect(optionalSkillTelemetry.parse(value)).toBeUndefined();
});
