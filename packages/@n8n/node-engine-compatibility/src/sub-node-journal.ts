import type { JsonValue } from '@n8n/engine';
import { UnexpectedError } from '@n8n/errors';
import type { IRunData, ITaskData } from 'n8n-workflow';
import { jsonParse, jsonStringify } from 'n8n-workflow';

import type { SubNode, SubNodeRunJournalEntry } from './types';
import { toV1ErrorDetails } from './v1-error-details';

type JournaledConnectionType = SubNodeRunJournalEntry['connectionType'];

function isJournaled(connectionType: string): connectionType is JournaledConnectionType {
	return connectionType === 'ai_languageModel' || connectionType === 'ai_memory';
}

function journaledSubNodes(
	subNodes: SubNode[] = [],
	found = new Map<string, JournaledConnectionType>(),
): Map<string, JournaledConnectionType> {
	for (const { name, connectionType, config } of subNodes) {
		if (isJournaled(connectionType)) found.set(name, connectionType);
		journaledSubNodes(config.subNodes, found);
	}
	return found;
}

function toJson(value: unknown): JsonValue {
	return jsonParse<JsonValue>(jsonStringify(value));
}

function toEntry(
	node: string,
	connectionType: JournaledConnectionType,
	run: ITaskData,
): SubNodeRunJournalEntry {
	const parentNode = run.source[0]?.previousNode;
	if (parentNode === undefined) {
		throw new UnexpectedError(`The run of sub-node "${node}" names no parent node`);
	}
	const { startTime, executionTime } = run;
	const entry = {
		type: 'sub-node-run' as const,
		node,
		parentNode,
		connectionType,
		startTime,
		executionTime,
	};
	if (run.executionStatus === 'success') {
		return { ...entry, status: 'success', output: toJson(run.data?.[connectionType] ?? []) };
	}
	if (run.executionStatus === 'error' && run.error) {
		const { name, message } = run.error;
		return {
			...entry,
			status: 'error',
			error: { name, message, details: toV1ErrorDetails(run.error) ?? null },
		};
	}
	return { ...entry, status: 'running' };
}

export function trackSubNodeRuns(
	runData: IRunData,
	subNodes: SubNode[] | undefined,
): () => SubNodeRunJournalEntry[] {
	const tracked = [...journaledSubNodes(subNodes)].map(([name, connectionType]) => ({
		name,
		connectionType,
		// `runData` also holds the outputs of earlier steps, by node name.
		knownRuns: runData[name]?.length ?? 0,
	}));

	return () =>
		tracked
			.flatMap(({ name, connectionType, knownRuns }) =>
				(runData[name] ?? []).slice(knownRuns).map((run) => ({ name, connectionType, run })),
			)
			.sort((a, b) => a.run.executionIndex - b.run.executionIndex)
			.map(({ name, connectionType, run }) => toEntry(name, connectionType, run));
}
