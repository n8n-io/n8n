/**
 * Turns a model comparison report into run tiles: one tile for each gold case, one agent line for
 * each model.
 *
 * A run has a session from its first turn. While the run goes on, the tile reads the session every
 * few seconds and shows its latest step (a tool call or a reply). Before the first step it shows
 * "Thinking…" and the elapsed time that this page measured. When a run ends, the tile reads the
 * session once more. A run that this page watched with no step shows its session played back
 * (real text, sped-up timing). A short "Checking…" follows, then the verdicts land. A run that
 * ended before the page opened shows its verdict and its last reply at once.
 *
 * Every tile uses the columns layout from the start: one column for each model.
 *
 * A finished tile shows the goal of its case (when a comparison found it) as its user line, and each
 * verdict line shows the reason of the goal check. A run with no reason shows its last reply.
 */
import type {
	ModelComparisonCaseRow,
	ModelComparisonCaseRun,
	ModelComparisonReport,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';

import type {
	AgentRunLineData,
	AgentRunLineKind,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import { endedSame } from '@/features/agents/components/runs/agentRunTile.utils';
import { USER_LINE_ID } from '@/features/agents/components/runs/useAgentRunTile';
import { shortCaseTitle } from '@/features/agents/utils/case-title';
import type { ThreadDetail } from '@/features/agents/composables/useAgentThreadsApi';

/** Time between two played-back steps of a finished session: long enough to read one line. */
const PLAYBACK_STEP_MS = 900;
/** The longest reason that a line shows. The line ends with an ellipsis after it. */
const REASON_MAX_LENGTH = 160;
/** How long a watched row shows "Checking…" before its verdicts land. */
const CHECKING_MS = 700;
/** Time between two reads of the session of a run that goes on. */
const LIVE_READ_MS = 2000;
/** How many times the tile reads the session of a finished run before it gives up. */
const FINAL_READ_ATTEMPTS = 3;

export interface SessionStep {
	role: 'user' | 'agent';
	kind: 'user' | 'tool' | 'agent';
	text: string;
	step: number;
}

export interface ComparisonRunTile {
	id: string;
	title: string;
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId: string | undefined;
	startedAt: number | undefined;
	/** The replay session of each line, by line id, so a click can open it. */
	sessionByLine: Record<string, string>;
	/** How long each model's session ran, by line id, once the session is read. */
	durationByLine: Record<string, number>;
	/** Finished, and every model ended the same way. The list moves the row to the end. */
	same: boolean;
	/** The page watched this row run, so its finish animates. */
	animate: boolean;
}

const FINISHED_RUN = new Set(['completed', 'failed', 'cancelled']);
const FINISHED_COMPARISON = new Set(['completed', 'failed', 'cancelled']);

/** The first line of a reply, without markdown marks, for one line of a tile. */
export function plainReason(text: string): string {
	const firstLine =
		text
			.replace(/[*_`#>]/g, '')
			.split('\n')
			.map((line) => line.trim())
			.find((line) => line.length > 0) ?? '';
	return firstLine.length > REASON_MAX_LENGTH
		? `${firstLine.slice(0, REASON_MAX_LENGTH - 1)}…`
		: firstLine;
}

/** The user messages, tool calls and replies of a session, in order. Internal tools are left out. */
export function sessionSteps(
	detail: ThreadDetail,
	usedTool: (tool: string) => string,
): SessionStep[] {
	const steps: SessionStep[] = [];
	const push = (step: Omit<SessionStep, 'step'>) => steps.push({ ...step, step: steps.length });
	for (const execution of detail.executions) {
		if (execution.userMessage) push({ role: 'user', kind: 'user', text: execution.userMessage });
		for (const item of execution.timeline ?? []) {
			if (item.type === 'tool-call' && typeof item.name === 'string' && !item.name.includes('.')) {
				push({ role: 'agent', kind: 'tool', text: usedTool(item.name.replace(/_/g, ' ')) });
			} else if (item.type === 'text' && typeof item.content === 'string' && item.content.trim()) {
				push({ role: 'agent', kind: 'agent', text: plainReason(item.content) });
			}
		}
	}
	return steps;
}

function verdictKind(run: ModelComparisonCaseRun): AgentRunLineKind {
	if (run.status === 'failed') return 'failed';
	if (run.status === 'cancelled') return 'inconclusive';
	return run.verdict ?? 'inconclusive';
}

function shortModel(model: string): string {
	return model.split('/').pop() ?? model;
}

export function useComparisonRunTiles(
	report: Ref<ModelComparisonReport | undefined>,
	loadSession: (sessionId: string) => Promise<ThreadDetail>,
	/** The models to show, baseline first. All the models of the report when not set. */
	modelKeys?: Ref<readonly string[] | undefined>,
) {
	const i18n = useI18n();
	const thinking = i18n.baseText('agentRunTile.line.thinking');
	const waiting = i18n.baseText('agentRunTile.line.waiting');
	const wanted = (goal: string) =>
		i18n.baseText('agentRunTile.line.wanted', { interpolate: { goal } });
	const usedTool = (tool: string) =>
		i18n.baseText('agentRunTile.line.usedTool', { interpolate: { tool } });
	const unreadable = i18n.baseText('agentRunTile.line.unreadable');

	const sessions = ref<Record<string, SessionStep[]>>({});
	/** Sessions that were read after their run ended. Only these are complete. */
	const finalRead = ref<Record<string, true>>({});
	/** Sessions that could not be read after their run ended, even after a few tries. */
	const readFailed = ref<Record<string, true>>({});
	const readAttempts = new Map<string, number>();
	/** The scope is gone: reads that end now must not change state or start timers. */
	let disposed = false;
	/** Runs whose steps this page showed while they went on. They do not play back at the end. */
	const liveSeen = ref<Record<string, true>>({});
	const liveTimers = new Map<string, ReturnType<typeof setInterval>>();
	const liveLoading = new Set<string>();
	/** The run time of each read session, from its executions. */
	const durations = ref<Record<string, number>>({});
	/** Runs that this page saw running. Only these play their session back. */
	const seenRunning = ref<Record<string, true>>({});
	/** The step that a playing run shows, by run id. Gone when the playback ends. */
	const playback = ref<Record<string, number>>({});
	const rowStartedAt = ref<Record<string, number>>({});
	const lastChanged = ref<Record<string, string>>({});
	/** Rows that show "Checking…" now, and rows that already did. */
	const checking = ref<Record<string, true>>({});
	const checked = new Set<string>();
	const loading = new Set<string>();
	const timers = new Set<ReturnType<typeof setInterval>>();

	function play(row: ModelComparisonCaseRow, modelKey: string, run: ModelComparisonCaseRun) {
		const steps = run.sessionId ? sessions.value[run.sessionId] : undefined;
		if (!steps?.length) return;
		playback.value = { ...playback.value, [run.runId]: 0 };
		const timer = setInterval(() => {
			const next = (playback.value[run.runId] ?? 0) + 1;
			const step = steps[next];
			if (!step) {
				clearInterval(timer);
				timers.delete(timer);
				const { [run.runId]: _done, ...rest } = playback.value;
				playback.value = rest;
				lastChanged.value = { ...lastChanged.value, [row.originalThreadId]: modelKey };
				return;
			}
			playback.value = { ...playback.value, [run.runId]: next };
			lastChanged.value = {
				...lastChanged.value,
				[row.originalThreadId]: step.role === 'user' ? USER_LINE_ID : modelKey,
			};
		}, PLAYBACK_STEP_MS);
		timers.add(timer);
	}

	/** Reads the steps of a run that goes on, so the tile shows them as they land. */
	async function readLive(
		row: ModelComparisonCaseRow,
		modelKey: string,
		run: ModelComparisonCaseRun,
	) {
		const sessionId = run.sessionId;
		if (!sessionId || liveLoading.has(sessionId)) return;
		liveLoading.add(sessionId);
		try {
			const steps = sessionSteps(await loadSession(sessionId), usedTool);
			if (disposed) return;
			// The read after the end is complete. A late live read must not replace it.
			if (finalRead.value[sessionId]) return;
			if (steps.length > (sessions.value[sessionId]?.length ?? 0)) {
				lastChanged.value = { ...lastChanged.value, [row.originalThreadId]: modelKey };
			}
			sessions.value = { ...sessions.value, [sessionId]: steps };
			liveSeen.value = { ...liveSeen.value, [run.runId]: true };
		} catch {
			// The line keeps "Thinking…". The next read tries again.
		} finally {
			liveLoading.delete(sessionId);
		}
	}

	function watchLive(row: ModelComparisonCaseRow, modelKey: string, run: ModelComparisonCaseRun) {
		if (!run.sessionId || liveTimers.has(run.runId)) return;
		void readLive(row, modelKey, run);
		liveTimers.set(
			run.runId,
			setInterval(() => {
				void readLive(row, modelKey, run);
			}, LIVE_READ_MS),
		);
	}

	function stopLive(runId: string) {
		const timer = liveTimers.get(runId);
		if (timer === undefined) return;
		clearInterval(timer);
		liveTimers.delete(runId);
	}

	async function fetchSession(
		row: ModelComparisonCaseRow,
		modelKey: string,
		run: ModelComparisonCaseRun,
	) {
		const sessionId = run.sessionId;
		if (!sessionId || finalRead.value[sessionId] || loading.has(sessionId)) return;
		loading.add(sessionId);
		try {
			const detail = await loadSession(sessionId);
			if (disposed) return;
			sessions.value = { ...sessions.value, [sessionId]: sessionSteps(detail, usedTool) };
			finalRead.value = { ...finalRead.value, [sessionId]: true };
			durations.value = {
				...durations.value,
				[sessionId]: detail.executions.reduce(
					(sum, execution) => sum + (execution.duration ?? 0),
					0,
				),
			};
			// A run that showed its steps live has nothing left to play.
			if (seenRunning.value[run.runId] && !liveSeen.value[run.runId]) play(row, modelKey, run);
		} catch {
			if (disposed) return;
			const attempts = (readAttempts.get(sessionId) ?? 0) + 1;
			readAttempts.set(sessionId, attempts);
			if (attempts < FINAL_READ_ATTEMPTS) {
				const timer = setTimeout(() => {
					timers.delete(timer);
					void fetchSession(row, modelKey, run);
				}, LIVE_READ_MS);
				timers.add(timer);
				return;
			}
			// The line shows the verdict, and says that the conversation could not be read.
			readFailed.value = { ...readFailed.value, [sessionId]: true };
			finalRead.value = { ...finalRead.value, [sessionId]: true };
		} finally {
			loading.delete(sessionId);
		}
	}

	watch(
		report,
		(value) => {
			if (!value) return;
			for (const row of value.cases) {
				for (const [modelKey, runs] of Object.entries(row.byModel)) {
					const run = runs[0];
					if (!run) continue;
					if (run.status === 'running') {
						if (!seenRunning.value[run.runId]) {
							seenRunning.value = { ...seenRunning.value, [run.runId]: true };
							lastChanged.value = { ...lastChanged.value, [row.originalThreadId]: modelKey };
						}
						if (rowStartedAt.value[row.originalThreadId] === undefined) {
							rowStartedAt.value = { ...rowStartedAt.value, [row.originalThreadId]: Date.now() };
						}
						watchLive(row, modelKey, run);
					} else {
						stopLive(run.runId);
					}
					if (FINISHED_RUN.has(run.status)) void fetchSession(row, modelKey, run);
				}
			}
		},
		{ immediate: true },
	);

	onScopeDispose(() => {
		disposed = true;
		for (const timer of timers) clearInterval(timer);
		for (const timer of liveTimers.values()) clearInterval(timer);
		liveTimers.clear();
	});

	function agentLine(modelKey: string, label: string, run: ModelComparisonCaseRun | undefined) {
		const base = { id: modelKey, role: 'agent' as const, label, runId: run?.runId };
		if (!run || run.status === 'queued')
			return { ...base, kind: 'waiting' as const, text: waiting };
		const steps = run.sessionId ? (sessions.value[run.sessionId] ?? []) : [];
		// A run that goes on shows its latest step. A watched run stays live until its session is read
		// after the end (and played back, when it showed nothing live), so it does not flash its
		// verdict first.
		const awaitingRead =
			seenRunning.value[run.runId] && run.sessionId && !finalRead.value[run.sessionId];
		if (run.status === 'running' || awaitingRead) {
			const current = [...steps].reverse().find((step) => step.role === 'agent');
			return current
				? { ...base, kind: current.kind, text: current.text, step: current.step }
				: { ...base, kind: 'thinking' as const, text: thinking };
		}
		const at = playback.value[run.runId];
		if (at !== undefined) {
			const shown = steps.slice(0, at + 1).filter((step) => step.role === 'agent');
			const current = shown[shown.length - 1];
			return current
				? { ...base, kind: current.kind, text: current.text, step: current.step }
				: { ...base, kind: 'thinking' as const, text: thinking };
		}
		const lastReply = [...steps].reverse().find((step) => step.kind === 'agent');
		const reason = run.verdictReason ? plainReason(run.verdictReason) : '';
		if (reason) return { ...base, kind: verdictKind(run), text: reason };
		const failedRead = run.sessionId && readFailed.value[run.sessionId];
		return {
			...base,
			kind: verdictKind(run),
			text: lastReply?.text ?? (failedRead ? unreadable : ''),
			...(lastReply ? { step: lastReply.step } : {}),
		};
	}

	const shownModels = computed(() => {
		const models = report.value?.models ?? [];
		const keys = modelKeys?.value;
		return keys ? models.filter((model) => keys.includes(model.modelKey)) : models;
	});

	/** Rows that the page watched, whose runs have all finished and played back. */
	const readyRows = computed(() => {
		const value = report.value;
		if (!value) return [];
		return value.cases
			.filter((row) => {
				const runs = shownModels.value.map((model) => row.byModel[model.modelKey]?.[0]);
				return (
					runs.every((run) => run && FINISHED_RUN.has(run.status)) &&
					runs.some((run) => run && seenRunning.value[run.runId]) &&
					!runs.some((run) => run && playback.value[run.runId] !== undefined)
				);
			})
			.map((row) => row.originalThreadId);
	});

	watch(
		readyRows,
		(ids) => {
			for (const id of ids) {
				if (checked.has(id)) continue;
				checked.add(id);
				checking.value = { ...checking.value, [id]: true };
				const timer = setTimeout(() => {
					timers.delete(timer);
					const { [id]: _done, ...rest } = checking.value;
					checking.value = rest;
				}, CHECKING_MS);
				timers.add(timer);
			}
		},
		{ immediate: true },
	);

	const tiles = computed((): ComparisonRunTile[] => {
		const value = report.value;
		if (!value) return [];
		return value.cases.map((row) => {
			const sessionByLine: Record<string, string> = {};
			const durationByLine: Record<string, number> = {};
			let userText = row.caseTitle;
			let userStep: number | undefined;
			const agents = shownModels.value.map((model) => {
				const run = row.byModel[model.modelKey]?.[0];
				if (run?.sessionId) sessionByLine[model.modelKey] = run.sessionId;
				const duration = run?.sessionId ? durations.value[run.sessionId] : undefined;
				if (duration !== undefined) durationByLine[model.modelKey] = duration;
				const at = run ? playback.value[run.runId] : undefined;
				// The user line follows the steps that the line shows: the played ones, or the live ones.
				const shownUpTo = at !== undefined ? at + 1 : run?.status === 'running' ? Infinity : 0;
				if (run?.sessionId && shownUpTo > 0) {
					const users = (sessions.value[run.sessionId] ?? [])
						.slice(0, shownUpTo)
						.filter((step) => step.role === 'user');
					const latest = users[users.length - 1];
					if (latest) {
						userText = latest.text;
						userStep = latest.step;
						sessionByLine[USER_LINE_ID] = run.sessionId;
					}
				}
				return agentLine(model.modelKey, shortModel(model.model), run);
			});
			const runs = shownModels.value.map((model) => row.byModel[model.modelKey]?.[0]);
			const anyRunning = runs.some((run) => run?.status === 'running');
			const allFinished = runs.every((run) => run && FINISHED_RUN.has(run.status));
			const playing = runs.some((run) => run && playback.value[run.runId] !== undefined);
			const watched = runs.some((run) => run && seenRunning.value[run.runId]);
			let phase: AgentRunPhase;
			if (playing || anyRunning) phase = 'running';
			else if (!allFinished) phase = 'queued';
			else if (checking.value[row.originalThreadId]) phase = 'checking';
			// A row that the page watched keeps its live finish. A row that was over before stays quiet.
			else if (watched) phase = 'done';
			else phase = 'ended';
			const finished = phase === 'done' || phase === 'ended';
			// While the row runs, the user line shows the latest user message (the first one is the
			// case title). A finished row shows the goal of the case, when it is known.
			const lines: AgentRunLineData[] = [
				...(finished
					? row.goal
						? [
								{
									id: USER_LINE_ID,
									role: 'user' as const,
									kind: 'user' as const,
									text: wanted(row.goal),
								},
							]
						: []
					: [
							{
								id: USER_LINE_ID,
								role: 'user' as const,
								kind: 'user' as const,
								text: userText,
								...(userStep !== undefined ? { step: userStep } : {}),
							},
						]),
				...agents,
			];
			return {
				id: row.originalThreadId,
				// The backend sends the first user message as the title. A short name reads better.
				title: shortCaseTitle(row.caseTitle),
				phase,
				lines,
				focusLineId: phase === 'running' ? lastChanged.value[row.originalThreadId] : undefined,
				startedAt: rowStartedAt.value[row.originalThreadId],
				sessionByLine,
				durationByLine,
				same: endedSame(phase, lines),
				animate: watched,
			};
		});
	});

	/** Every row has finished, played back and checked: the block can show its numbers. */
	const settled = computed(
		() =>
			report.value !== undefined &&
			FINISHED_COMPARISON.has(report.value.status) &&
			Object.keys(playback.value).length === 0 &&
			Object.keys(checking.value).length === 0,
	);

	return { tiles, settled };
}
