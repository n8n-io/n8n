import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { looseAgentsFixture } from '../../../__tests__/fixtures/agent-package-fixtures';
import type { PackageWriter } from '../../../io/package-writer';
import type { ManifestEntry } from '../../../spec/manifest.schema';
import { serializedAgentSchema } from '../../../spec/serialized/agent.schema';
import type { ExportRequirements } from '../../requirements.types';
import type { AgentSelectionExportResult, PreparedAgentExport } from '../agent-export.types';
import { AgentSelectionExporter, withoutSkillPins } from '../agent-selection.exporter';
import { AgentExporter } from '../agent.exporter';

type SkillRefs = NonNullable<NonNullable<PreparedAgentExport['content']['config']>['skills']>;

const localVersionId = '0b5f3c1e-7d2a-4c9b-8e61-2f4a9d3c7b10';
const snapshotId = '6a1d8e42-93cf-4b07-a5d2-c8e1f0b49a37';

function preparedAgent(skills: SkillRefs): PreparedAgentExport {
	const content = serializedAgentSchema.parse(
		looseAgentsFixture().files['agents/support/agent.json'],
	);
	content.config = { ...content.config!, skills };
	return { projectId: 'project-1', content, metadata: mock<PreparedAgentExport['metadata']>() };
}

function selectionOf(agents: PreparedAgentExport[]): AgentSelectionExportResult {
	return {
		agents,
		projectEntries: [],
		projectTargetsById: new Map(),
		requirements: mock<ExportRequirements>(),
		workflowRequirements: [],
		agentRequirements: [],
		agentIds: [],
		counts: { agents: agents.length },
	};
}

describe('AgentSelectionExporter.write', () => {
	const agentExporter = mock<AgentExporter>();
	const writer = mock<PackageWriter>();
	const exporter = new AgentSelectionExporter(
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
	);

	beforeEach(() => {
		vi.clearAllMocks();
		Container.set(AgentExporter, agentExporter);
		agentExporter.write.mockResolvedValue(mock<ManifestEntry>());
	});

	it('writes the snapshot ID of each pin and leaves the prepared Agent unchanged', async () => {
		const prepared = preparedAgent([
			{ type: 'skill', id: 'pinned_skill', versionId: localVersionId },
			{ type: 'skill', id: 'following_skill' },
		]);

		await exporter.write(selectionOf([prepared]), writer, new Map([[localVersionId, snapshotId]]));

		expect(agentExporter.write.mock.calls[0][0].content.config?.skills).toEqual([
			{ type: 'skill', id: 'pinned_skill', versionId: snapshotId },
			{ type: 'skill', id: 'following_skill' },
		]);
		expect(prepared.content.config?.skills).toEqual([
			{ type: 'skill', id: 'pinned_skill', versionId: localVersionId },
			{ type: 'skill', id: 'following_skill' },
		]);
	});

	it('throws instead of writing a pin without a snapshot ID as a follower', async () => {
		const prepared = preparedAgent([
			{ type: 'skill', id: 'pinned_skill', versionId: localVersionId },
		]);

		await expect(exporter.write(selectionOf([prepared]), writer, new Map())).rejects.toThrow(
			UnexpectedError,
		);
		expect(agentExporter.write).not.toHaveBeenCalled();
	});
});

describe('withoutSkillPins', () => {
	it('turns every pin into a follower and leaves the prepared Agent unchanged', () => {
		const prepared = preparedAgent([
			{ type: 'skill', id: 'pinned_skill', versionId: localVersionId },
			{ type: 'skill', id: 'following_skill' },
		]);

		const [agent] = withoutSkillPins(selectionOf([prepared])).agents;

		expect(agent.content.config?.skills).toEqual([
			{ type: 'skill', id: 'pinned_skill' },
			{ type: 'skill', id: 'following_skill' },
		]);
		expect(prepared.content.config?.skills?.[0]).toHaveProperty('versionId', localVersionId);
	});

	it('returns an Agent without pins as it is', () => {
		const prepared = preparedAgent([{ type: 'skill', id: 'following_skill' }]);

		expect(withoutSkillPins(selectionOf([prepared])).agents[0]).toBe(prepared);
	});
});
