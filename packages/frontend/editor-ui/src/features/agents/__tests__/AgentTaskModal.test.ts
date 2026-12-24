import { createTestingPinia } from '@pinia/testing';
import { AGENT_TASK_OBJECTIVE_MAX_LENGTH, type AgentTaskDto } from '@n8n/api-types';
import { configure, fireEvent, waitFor } from '@testing-library/vue';
import { defineComponent, h, nextTick, onMounted, ref, watch } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { AGENT_TRIGGER_REDESIGN_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';

import AgentTaskModal from '../components/AgentTaskModal.vue';
import { formatScheduleDateTime, formatTimeOfDay } from '../utils/scheduleBuilder';
import { AgentModalTestStub } from './utils/AgentModalTestStub';

vi.mock('@tiptap/vue-3/menus', () => ({
	BubbleMenu: { template: '<div><slot /></div>' },
}));

// Components use `data-testid`; the global setup configures `data-test-id`.
configure({ testIdAttribute: 'data-testid' });

vi.mock('@n8n/i18n', () => {
	const i18n = {
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) => {
			if (key === 'agents.builder.tasks.schedule.summary') {
				return `${options?.interpolate?.description} · ${options?.interpolate?.execution}`;
			}
			if (key.startsWith('agents.builder.triggers.schedule.')) {
				return options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key;
			}
			return options?.interpolate?.occurrence ? `${key} ${options.interpolate.occurrence}` : key;
		},
	};
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

const { rootStoreMock } = vi.hoisted(() => ({
	rootStoreMock: { restApiContext: {}, timezone: 'UTC' },
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => rootStoreMock,
}));

// Captured before any test installs fake timers: `vi.useFakeTimers()` swaps
// `Intl.DateTimeFormat` for a wrapper that still builds real instances, so a spy
// on the wrapper's prototype is never reached — this one is.
const RealDateTimeFormat = Intl.DateTimeFormat;

/** Pin the zone `Intl` reports for the machine viewing the modal. */
function setBrowserTimezone(timeZone: string): void {
	const resolved = new RealDateTimeFormat().resolvedOptions();
	vi.spyOn(RealDateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
		...resolved,
		timeZone,
	});
}

const createAgentTaskSpy = vi.fn();
const updateAgentTaskSpy = vi.fn();
const deleteAgentTaskSpy = vi.fn();
vi.mock('../composables/useAgentApi', () => ({
	createAgentTask: (...args: unknown[]) => createAgentTaskSpy(...args),
	deleteAgentTask: (...args: unknown[]) => deleteAgentTaskSpy(...args),
	updateAgentTask: (...args: unknown[]) => updateAgentTaskSpy(...args),
}));

const MODAL_NAME = 'AgentTaskModal';

interface FormInputStubValidator {
	validate: (value: unknown, config?: unknown) => false | { message?: string; messageKey?: string };
}

// Real N8nFormInput renders its error text inside an internal wrapper, not on
// the element carrying `data-testid` — this stub forwards `data-testid` (and
// other attrs) straight onto the input and replicates just enough validation
// (required + the caller's custom validators) to drive `@validate` for real.
const N8nFormInputStub = defineComponent({
	name: 'N8nFormInput',
	inheritAttrs: false,
	props: [
		'modelValue',
		'label',
		'required',
		'showValidationWarnings',
		'validationRules',
		'validators',
	],
	emits: ['update:modelValue', 'validate'],
	setup(props, { emit, attrs }) {
		function computeError(): string | null {
			const value = typeof props.modelValue === 'string' ? props.modelValue : '';
			if (props.required && !value.trim()) return 'This field is required';
			for (const rule of (props.validationRules ?? []) as Array<{
				name: string;
				config?: unknown;
			}>) {
				const validator = (
					props.validators as Record<string, FormInputStubValidator> | undefined
				)?.[rule.name];
				const result = validator?.validate(value, rule.config);
				if (result) return result.message ?? result.messageKey ?? 'Invalid';
			}
			return null;
		}
		function emitValidity() {
			emit('validate', computeError() === null);
		}
		onMounted(emitValidity);
		watch(() => props.modelValue, emitValidity);
		return () => {
			const error = computeError();
			return h('div', [
				h('input', {
					...attrs,
					value: props.modelValue,
					onInput: (event: Event) =>
						emit('update:modelValue', (event.target as HTMLInputElement).value),
				}),
				props.showValidationWarnings && error ? h('span', error) : null,
			]);
		};
	},
});

// Modal + Select/Option use filename-inferred names (no N8n prefix).
const stubs = {
	AgentModal: AgentModalTestStub,
	N8nText: { template: '<span v-bind="$attrs"><slot /></span>' },
	N8nTooltip: { template: '<span><slot /></span>' },
	N8nIcon: { template: '<span />' },
	N8nButton: {
		props: ['disabled', 'loading'],
		emits: ['click'],
		template:
			'<button v-bind="$attrs" :disabled="disabled" @click="$emit(\'click\')"><slot name="icon" /><slot /></button>',
	},
	N8nSwitch: {
		props: ['modelValue'],
		emits: ['update:modelValue'],
		template:
			'<button v-bind="$attrs" role="switch" :aria-checked="String(modelValue)" @click="$emit(\'update:modelValue\', !modelValue)" />',
	},
	AgentTestButton: {
		props: ['isRunnable', 'testId', 'validationIssues', 'variant', 'disabledReason'],
		emits: ['open-preview'],
		template:
			'<button :data-testid="testId" :data-variant="variant" :disabled="!isRunnable || !!disabledReason" @click="isRunnable && !disabledReason && $emit(\'open-preview\')">Preview</button>',
	},
	N8nInput: {
		props: ['modelValue'],
		template:
			'<input v-bind="$attrs" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
	},
	// N8nFormInput uses a filename-inferred name (no N8n prefix), same as MarkdownEditor/Select below.
	FormInput: N8nFormInputStub,
	// N8nMarkdownEditor uses a filename-inferred name (no N8n prefix).
	MarkdownEditor: {
		props: ['modelValue', 'showToolbar'],
		template:
			'<textarea v-bind="$attrs" :value="modelValue" :data-show-toolbar="showToolbar" @input="$emit(\'update:modelValue\', $event.target.value)" />',
	},
	// N8nSelect2 and N8nCombobox take their choices from `items`, not from a
	// slot. A select with no options ignores `fireEvent.update`, so the stub
	// renders one option per item.
	Select: {
		props: ['modelValue', 'items', 'size'],
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items || []" :key="String(item.value)" :value="item.value">{{ item.label }}</option></select>',
	},
	Combobox: {
		props: ['modelValue', 'items'],
		emits: ['update:modelValue'],
		template:
			'<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items || []" :key="String(item.value)" :value="item.value">{{ item.label }}</option></select>',
	},
	Option: { props: ['value', 'label'], template: '<option :value="value">{{ label }}</option>' },
};

function renderModal(dataOverrides: Record<string, unknown> = {}, { realEditor = false } = {}) {
	const onSaved = vi.fn();
	const renderComponent = createComponentRenderer(AgentTaskModal, {
		global: { stubs: { ...stubs, MarkdownEditor: realEditor ? false : stubs.MarkdownEditor } },
	});
	const result = renderComponent({
		props: {
			modalName: MODAL_NAME,
			data: { projectId: 'p1', agentId: 'a1', isPublished: true, onSaved, ...dataOverrides },
		},
	});
	return { ...result, onSaved };
}

function makeTask(overrides: Partial<AgentTaskDto> = {}): AgentTaskDto {
	return {
		id: 'task-9',
		name: 'Existing',
		objective: 'Obj',
		cronExpression: '0 9 * * *',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

/** The form hands the task name to the modal title after the first render. */
async function syncTitle() {
	await nextTick();
	await nextTick();
}

describe('AgentTaskModal', () => {
	let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useRealTimers();
		rootStoreMock.timezone = 'UTC';
		createTestingPinia({ stubActions: false });
		// The zone list the schedule's timezone selector offers, trimmed to what
		// these tests pick from.
		mockedStore(useSettingsStore).getTimezones = vi
			.fn()
			.mockResolvedValue({ 'Asia/Tokyo': 'Asia/Tokyo', 'Europe/London': 'Europe/London' });
		uiStore = mockedStore(useUIStore);
		uiStore.openModal(MODAL_NAME);
		uiStore.closeModal = vi.fn();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('creates a published task with the form values', async () => {
		createAgentTaskSpy.mockResolvedValue({});
		const { getByTestId, onSaved } = renderModal();

		expect(getByTestId('agent-task-objective-input')).toHaveAttribute(
			'data-show-toolbar',
			'floating',
		);
		await fireEvent.update(getByTestId('agent-modal-title-input'), 'My Task');
		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
		await fireEvent.click(getByTestId('agent-task-save'));

		await waitFor(() => expect(createAgentTaskSpy).toHaveBeenCalled());
		expect(createAgentTaskSpy).toHaveBeenCalledWith(
			{},
			'p1',
			'a1',
			expect.objectContaining({
				name: 'My Task',
				objective: 'Do the thing',
				cronExpression: '0 9 * * *',
				enabled: true,
			}),
		);
		expect(onSaved).toHaveBeenCalled();
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('creates the task ref enabled even when the agent is not published', async () => {
		createAgentTaskSpy.mockResolvedValue({});
		const { getByTestId } = renderModal({ isPublished: false });

		await fireEvent.update(getByTestId('agent-modal-title-input'), 'My Task');
		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
		await fireEvent.click(getByTestId('agent-task-save'));

		await waitFor(() => expect(createAgentTaskSpy).toHaveBeenCalled());
		expect(createAgentTaskSpy).toHaveBeenCalledWith(
			{},
			'p1',
			'a1',
			expect.objectContaining({ enabled: true }),
		);
	});

	it('waits for persistence before creating a task', async function waitForPersistence() {
		let resolvePersistence!: () => void;
		const persistence = new Promise<void>(function capturePersistenceResolver(resolve) {
			resolvePersistence = resolve;
		});
		const ensureAgentPersisted = vi.fn().mockReturnValue(persistence);
		createAgentTaskSpy.mockResolvedValue({});
		const { getByTestId, onSaved } = renderModal({
			isPublished: false,
			ensureAgentPersisted,
		});

		await fireEvent.update(getByTestId('agent-modal-title-input'), 'My Task');
		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
		await fireEvent.click(getByTestId('agent-task-save'));

		expect(ensureAgentPersisted).toHaveBeenCalledOnce();
		expect(createAgentTaskSpy).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		expect(getByTestId('agent-task-save')).toBeDisabled();

		resolvePersistence();

		await waitFor(function expectTaskSaved() {
			expect(onSaved).toHaveBeenCalledOnce();
		});
		expect(createAgentTaskSpy).toHaveBeenCalledExactlyOnceWith(
			{},
			'p1',
			'a1',
			expect.objectContaining({ name: 'My Task', objective: 'Do the thing', enabled: true }),
		);
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('does not create a task when persistence fails', async function rejectFailedPersistence() {
		const ensureAgentPersisted = vi.fn().mockRejectedValue(new Error('Agent could not be saved'));
		const { getByTestId, getByText, onSaved } = renderModal({
			isPublished: false,
			ensureAgentPersisted,
		});

		await fireEvent.update(getByTestId('agent-modal-title-input'), 'My Task');
		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
		await fireEvent.click(getByTestId('agent-task-save'));

		await waitFor(function expectPersistenceError() {
			expect(getByText('Agent could not be saved')).toBeInTheDocument();
		});
		expect(ensureAgentPersisted).toHaveBeenCalledOnce();
		expect(createAgentTaskSpy).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		expect(getByTestId('agent-task-save')).toBeEnabled();
	});

	it('does not save when required fields are empty', async () => {
		const { getByTestId } = renderModal();

		await fireEvent.click(getByTestId('agent-task-save'));

		expect(createAgentTaskSpy).not.toHaveBeenCalled();
	});

	it('does not save when objective exceeds the maximum length', async () => {
		const { getByTestId, getByText } = renderModal();

		await fireEvent.update(getByTestId('agent-modal-title-input'), 'My Task');
		await fireEvent.update(
			getByTestId('agent-task-objective-input'),
			'x'.repeat(AGENT_TASK_OBJECTIVE_MAX_LENGTH + 1),
		);
		await fireEvent.click(getByTestId('agent-task-save'));

		expect(createAgentTaskSpy).not.toHaveBeenCalled();
		expect(getByText('agents.builder.tasks.validation.objectiveMaxLength')).toBeInTheDocument();
	});

	it('shows the cron error immediately when opening a task with an invalid schedule', async () => {
		const { getByTestId, getByText } = renderModal({
			task: makeTask({ cronExpression: 'not a cron expression' }),
		});

		expect(getByTestId('agent-task-schedule-cron')).toBeInTheDocument();
		expect(getByText('agents.builder.tasks.validation.cronInvalid')).toBeInTheDocument();

		await fireEvent.click(getByTestId('agent-task-save'));

		expect(updateAgentTaskSpy).not.toHaveBeenCalled();
	});

	it('blocks saving when a valid custom schedule is edited into an invalid one', async () => {
		// A stepped cron isn't one of the builder's presets, so it opens in
		// custom mode already, without tripping the initial-invalid state.
		const { getByTestId } = renderModal({ task: makeTask({ cronExpression: '*/15 * * * *' }) });

		await fireEvent.update(getByTestId('agent-task-schedule-cron'), '99 99 * * *');
		await fireEvent.click(getByTestId('agent-task-save'));

		expect(updateAgentTaskSpy).not.toHaveBeenCalled();
	});

	it('updates an existing task without changing enabled', async () => {
		updateAgentTaskSpy.mockResolvedValue({});
		const { getByTestId } = renderModal({ task: makeTask() });

		await fireEvent.update(getByTestId('agent-modal-title-input'), 'Renamed');
		await fireEvent.click(getByTestId('agent-task-save'));

		await waitFor(() => expect(updateAgentTaskSpy).toHaveBeenCalled());
		expect(updateAgentTaskSpy).toHaveBeenCalledWith(
			{},
			'p1',
			'a1',
			'task-9',
			expect.objectContaining({ name: 'Renamed' }),
		);
	});

	it('saves an edited objective without changing identifiers or placeholders', async () => {
		const objective =
			'Call detect_anomalies(as_of) for github_* and custom:<metric_id> & report results';
		updateAgentTaskSpy.mockResolvedValue({});
		const { getByTestId } = renderModal({ task: makeTask({ objective }) }, { realEditor: true });
		await waitFor(() => {
			expect(getByTestId('agent-task-objective-input').querySelector('p')).toHaveTextContent(
				objective,
			);
		});
		const paragraph = getByTestId('agent-task-objective-input').querySelector('p')!;
		paragraph.textContent = `${objective}.`;
		await fireEvent.input(paragraph);
		await fireEvent.click(getByTestId('agent-task-save'));

		await waitFor(() => expect(updateAgentTaskSpy).toHaveBeenCalled());
		expect(updateAgentTaskSpy).toHaveBeenCalledWith(
			{},
			'p1',
			'a1',
			'task-9',
			expect.objectContaining({ objective: `${objective}.` }),
		);
	});

	it('allows manual Preview of a deactivated schedule without a modal toggle', async () => {
		const onPreview = vi.fn();
		const { getByTestId, queryByTestId, getByText } = renderModal({
			task: makeTask(),
			taskState: { enabled: false },
			isRunnable: true,
			onPreview,
		});

		expect(queryByTestId('agent-task-toggle')).not.toBeInTheDocument();
		expect(getByText(/agents\.builder\.capabilities\.deactivated/)).toBeInTheDocument();
		await syncTitle();
		await fireEvent.click(getByTestId('agent-task-preview'));

		expect(onPreview).toHaveBeenCalledWith({
			objective: 'Obj',
			taskId: 'task-9',
			source: 'schedule_modal',
		});
	});

	it('disables Preview of a new schedule until it is saved', async () => {
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({ isRunnable: true, onPreview });

		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Draft objective');
		const button = getByTestId('agent-task-preview');
		expect(button).toBeDisabled();
		await fireEvent.click(button);

		expect(onPreview).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
	});

	describe('schedule timezone', () => {
		/**
		 * Every case pins "now" so the expected occurrence is exact. Fake timers make
		 * `waitFor` unusable, but nothing here needs it: the async work is all
		 * microtasks (the timezone list load, the save call), so flushing ticks is
		 * enough.
		 */
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-01-01T13:00:00.000Z'));
			rootStoreMock.timezone = 'America/New_York';
		});

		/** The next run label reads "<key> <formatted occurrence>" via the i18n mock. */
		function expectNextRun(
			getByText: (text: string) => HTMLElement,
			at: string,
			inZone: string,
		): void {
			expect(
				getByText(
					`agents.builder.tasks.schedule.nextOccurrence ${formatScheduleDateTime(new Date(at), inZone)}`,
				),
			).toBeInTheDocument();
		}

		it('previews the next execution after a new task schedule changes', async () => {
			setBrowserTimezone('Asia/Tokyo');

			const { getByTestId, getByText, queryByText } = renderModal();

			expect(
				queryByText(/agents\.builder\.tasks\.schedule\.nextOccurrence/),
			).not.toBeInTheDocument();

			await fireEvent.update(getByTestId('agent-task-frequency'), 'weekly');

			expect(getByText(/agents\.builder\.tasks\.schedule\.nextOccurrence/)).toBeInTheDocument();
		});

		it("previews an existing task in the task's own timezone", () => {
			setBrowserTimezone('UTC');

			const { getByText } = renderModal({
				task: makeTask({ cronExpression: '0 8 * * *', timezone: 'Asia/Tokyo' }),
			});

			// 08:00 Tokyo on 2 Jan, in Tokyo time — not the viewer's, not the instance's.
			expectNextRun(getByText, '2026-01-01T23:00:00.000Z', 'Asia/Tokyo');
		});

		it('uses the localized custom schedule summary', () => {
			const { getByText } = renderModal({
				task: makeTask({ cronExpression: '*/15 * * * *', timezone: 'UTC' }),
			});

			expect(
				getByText(/Every 15 minutes · agents\.builder\.tasks\.schedule\.nextOccurrence/),
			).toBeInTheDocument();
		});

		it('previews a task saved without a timezone in the instance timezone', () => {
			setBrowserTimezone('Asia/Tokyo');

			const { getByText } = renderModal({
				task: makeTask({ cronExpression: '0 9 * * *', timezone: null }),
			});

			// Tasks predating per-task timezones really do run on the instance timezone.
			expectNextRun(getByText, '2026-01-01T14:00:00.000Z', 'America/New_York');
		});

		it('keeps a task on the instance timezone when the schedule is not touched', async () => {
			setBrowserTimezone('Asia/Tokyo');
			updateAgentTaskSpy.mockResolvedValue({});

			const { getByTestId } = renderModal({ task: makeTask({ timezone: null }) });

			await fireEvent.update(getByTestId('agent-modal-title-input'), 'Renamed');
			await fireEvent.click(getByTestId('agent-task-save'));

			// Editing anything else must not pin the task, or a later change to the
			// instance timezone would stop applying to it.
			expect(updateAgentTaskSpy).toHaveBeenCalledWith(
				{},
				'p1',
				'a1',
				'task-9',
				expect.objectContaining({ timezone: null }),
			);
		});

		it('re-previews and saves against a newly picked timezone', async () => {
			setBrowserTimezone('Asia/Tokyo');
			updateAgentTaskSpy.mockResolvedValue({});

			const { getByTestId, getByText } = renderModal({
				task: makeTask({ cronExpression: '0 9 * * *', timezone: 'Asia/Tokyo' }),
			});

			// Let the awaited timezone list land and re-render its options, so the
			// stubbed select can actually take the value below. Fake timers rule out
			// `waitFor`, but the load is pure microtasks.
			await Promise.resolve();
			await nextTick();
			await fireEvent.update(getByTestId('agent-task-timezone'), 'Europe/London');

			// 09:00 London on 2 Jan — 09:00 on the 1st has already passed in that zone.
			expectNextRun(getByText, '2026-01-02T09:00:00.000Z', 'Europe/London');

			await fireEvent.click(getByTestId('agent-task-save'));

			expect(updateAgentTaskSpy).toHaveBeenCalledWith(
				{},
				'p1',
				'a1',
				'task-9',
				expect.objectContaining({ cronExpression: '0 9 * * *', timezone: 'Europe/London' }),
			);
		});
	});

	it('opens Preview with the trimmed task objective', async () => {
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({
			task: makeTask({ objective: '  Test these instructions  ' }),
			taskState: { enabled: true },
			isRunnable: true,
			onPreview,
		});

		await syncTitle();
		await fireEvent.click(getByTestId('agent-task-preview'));

		expect(onPreview).toHaveBeenCalledWith({
			objective: 'Test these instructions',
			taskId: 'task-9',
			source: 'schedule_modal',
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('keeps Preview disabled when the agent is not runnable', async () => {
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({ task: makeTask(), isRunnable: false, onPreview });

		expect(getByTestId('agent-task-preview')).toBeDisabled();
		await fireEvent.click(getByTestId('agent-task-preview'));

		expect(onPreview).not.toHaveBeenCalled();
	});

	it('updates Test availability while the task modal is open', async () => {
		const reason = ref<string>();
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({
			task: makeTask(),
			isRunnable: true,
			onPreview,
			getPreviewDisabledReason: () => reason.value,
		});
		const button = getByTestId('agent-task-preview');
		expect(button).toBeEnabled();
		reason.value = 'Assistant is working';
		await nextTick();
		expect(button).toBeDisabled();
		await fireEvent.click(button);
		expect(onPreview).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		reason.value = undefined;
		await nextTick();
		expect(button).toBeEnabled();
		await fireEvent.click(button);
		expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ objective: 'Obj' }));
	});

	it('disables Preview while the schedule is being deleted', async () => {
		const pending = Promise.withResolvers<{ success: boolean }>();
		deleteAgentTaskSpy.mockReturnValueOnce(pending.promise);
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({ task: makeTask(), isRunnable: true, onPreview });

		await fireEvent.click(getByTestId('agent-task-delete'));
		const button = getByTestId('agent-task-preview');
		await waitFor(() => expect(button).toBeDisabled());
		await fireEvent.click(button);

		expect(onPreview).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		pending.resolve({ success: true });
	});

	it('saves unsaved edits first, then tests the saved task', async () => {
		const onPreview = vi.fn();
		const saved = makeTask({ objective: ' Edited objective ' });
		updateAgentTaskSpy.mockResolvedValue(saved);
		const { getByTestId, onSaved } = renderModal({
			task: makeTask({ objective: 'Saved objective' }),
			isRunnable: true,
			onPreview,
		});

		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Edited objective');
		await fireEvent.click(getByTestId('agent-task-preview'));

		await waitFor(() => expect(onPreview).toHaveBeenCalled());
		expect(updateAgentTaskSpy).toHaveBeenCalledWith(
			{},
			'p1',
			'a1',
			'task-9',
			expect.objectContaining({ objective: 'Edited objective' }),
		);
		expect(onSaved).toHaveBeenCalledTimes(1);
		expect(onPreview).toHaveBeenCalledWith({
			objective: 'Edited objective',
			taskId: 'task-9',
			source: 'schedule_modal',
		});
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('keeps the modal open and does not test when saving the edits fails', async () => {
		const onPreview = vi.fn();
		updateAgentTaskSpy.mockRejectedValue(new Error('Could not save'));
		const { getByTestId, getByText, onSaved } = renderModal({
			task: makeTask(),
			isRunnable: true,
			onPreview,
		});

		await fireEvent.update(getByTestId('agent-task-objective-input'), 'Edited objective');
		await fireEvent.click(getByTestId('agent-task-preview'));

		await waitFor(() => expect(getByText('Could not save')).toBeInTheDocument());
		expect(onPreview).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
	});

	it('keeps the modal open when the edits are invalid', async () => {
		const onPreview = vi.fn();
		const { getByTestId } = renderModal({ task: makeTask(), isRunnable: true, onPreview });

		await fireEvent.update(getByTestId('agent-task-objective-input'), '   ');
		await fireEvent.click(getByTestId('agent-task-preview'));

		expect(updateAgentTaskSpy).not.toHaveBeenCalled();
		expect(onPreview).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
	});

	it('tests an unchanged task without saving it', async () => {
		const onPreview = vi.fn();
		const { getByTestId, onSaved } = renderModal({
			task: makeTask({ objective: 'Saved objective' }),
			isRunnable: true,
			onPreview,
		});

		await syncTitle();
		await fireEvent.click(getByTestId('agent-task-preview'));

		expect(updateAgentTaskSpy).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
		expect(onPreview).toHaveBeenCalledWith(
			expect.objectContaining({ objective: 'Saved objective', taskId: 'task-9' }),
		);
	});

	it('removes an existing task immediately', async () => {
		deleteAgentTaskSpy.mockResolvedValue({ success: true });
		const { getByTestId, onSaved } = renderModal({
			task: makeTask(),
			taskState: { enabled: true },
		});

		await fireEvent.click(getByTestId('agent-task-delete'));

		await waitFor(() => expect(deleteAgentTaskSpy).toHaveBeenCalledWith({}, 'p1', 'a1', 'task-9'));
		expect(onSaved).toHaveBeenCalled();
		expect(uiStore.closeModal).toHaveBeenCalledWith(MODAL_NAME);
	});

	it('shows the edit-only controls for existing tasks', async () => {
		const { getByTestId, rerender, queryByTestId } = renderModal({
			task: makeTask(),
			taskState: { enabled: true },
			isRunnable: true,
		});

		expect(getByTestId('agent-task-delete')).toHaveTextContent('agents.builder.tasks.delete');
		expect(queryByTestId('agent-task-toggle')).not.toBeInTheDocument();
		expect(getByTestId('agent-task-preview')).toHaveTextContent('Preview');
		expect(getByTestId('agent-task-preview')).toHaveAttribute('data-variant', 'ghost');
		expect(getByTestId('agent-task-save')).toHaveTextContent('generic.save');
		expect(
			Array.from(getByTestId('agent-modal-footer-actions').querySelectorAll('button')).map(
				(button) => button.dataset.testid,
			),
		).toEqual(['agent-task-preview', 'agent-modal-cancel', 'agent-task-save']);
		expect(queryByTestId('agent-task-run')).not.toBeInTheDocument();

		await rerender({
			modalName: MODAL_NAME,
			data: {
				projectId: 'p1',
				agentId: 'a1',
				isPublished: true,
				isRunnable: true,
				onSaved: vi.fn(),
			},
		});

		expect(queryByTestId('agent-task-toggle')).toBeNull();
		expect(queryByTestId('agent-task-pause-control')).toBeNull();
		expect(queryByTestId('agent-task-delete')).toBeNull();
		expect(getByTestId('agent-task-preview')).toBeInTheDocument();
		expect(getByTestId('agent-task-save')).toBeInTheDocument();
	});

	describe('fallback schedule name', () => {
		function enableTriggerRedesignFlag() {
			usePostHog().overrides = {
				[AGENT_TRIGGER_REDESIGN_EXPERIMENT.name]: {
					value: AGENT_TRIGGER_REDESIGN_EXPERIMENT.variant,
				},
			};
		}

		it('uses the default New schedule name when the trigger redesign flag is off', async () => {
			createAgentTaskSpy.mockResolvedValue({});
			const { getByTestId } = renderModal();
			await syncTitle();

			expect(getByTestId('agent-modal-title-input')).toHaveValue(
				'agents.builder.tasks.defaultName',
			);

			await fireEvent.update(getByTestId('agent-task-frequency'), 'hourly');
			await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
			await fireEvent.click(getByTestId('agent-task-save'));

			await waitFor(() => expect(createAgentTaskSpy).toHaveBeenCalled());
			expect(createAgentTaskSpy).toHaveBeenCalledWith(
				{},
				'p1',
				'a1',
				expect.objectContaining({ name: 'agents.builder.tasks.defaultName' }),
			);
		});

		it('uses the schedule template string for new schedules when the trigger redesign flag is on and tracks schedule edits', async () => {
			enableTriggerRedesignFlag();
			createAgentTaskSpy.mockResolvedValue({});
			const { getByTestId } = renderModal();
			await syncTitle();

			expect(getByTestId('agent-modal-title-input')).toHaveValue(
				`agents.builder.triggers.schedule.daily:{"time":"${formatTimeOfDay(9, 0)}"}`,
			);

			await fireEvent.update(getByTestId('agent-task-frequency'), 'hourly');
			await syncTitle();
			expect(getByTestId('agent-modal-title-input')).toHaveValue(
				'agents.builder.triggers.schedule.hourly',
			);

			await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
			await fireEvent.click(getByTestId('agent-task-save'));

			await waitFor(() => expect(createAgentTaskSpy).toHaveBeenCalled());
			expect(createAgentTaskSpy).toHaveBeenCalledWith(
				{},
				'p1',
				'a1',
				expect.objectContaining({
					name: 'agents.builder.triggers.schedule.hourly',
					cronExpression: '0 * * * *',
				}),
			);
		});

		it('keeps a custom name when the schedule changes with the trigger redesign flag on', async () => {
			enableTriggerRedesignFlag();
			createAgentTaskSpy.mockResolvedValue({});
			const { getByTestId } = renderModal();
			await syncTitle();

			await fireEvent.update(getByTestId('agent-modal-title-input'), 'Morning brief');
			await fireEvent.update(getByTestId('agent-task-frequency'), 'hourly');
			await fireEvent.update(getByTestId('agent-task-objective-input'), 'Do the thing');
			await fireEvent.click(getByTestId('agent-task-save'));

			await waitFor(() => expect(createAgentTaskSpy).toHaveBeenCalled());
			expect(createAgentTaskSpy).toHaveBeenCalledWith(
				{},
				'p1',
				'a1',
				expect.objectContaining({ name: 'Morning brief', cronExpression: '0 * * * *' }),
			);
		});

		it('updates the fallback name for a valid custom cron expression when the trigger redesign flag is on', async () => {
			enableTriggerRedesignFlag();
			createAgentTaskSpy.mockResolvedValue({});
			const { getByTestId } = renderModal();
			await syncTitle();

			await fireEvent.update(getByTestId('agent-task-frequency'), 'custom');
			await syncTitle();
			expect(getByTestId('agent-modal-title-input')).toHaveValue(
				'agents.builder.tasks.defaultName',
			);

			await fireEvent.update(getByTestId('agent-task-schedule-cron'), '*/15 * * * *');
			await syncTitle();
			expect(getByTestId('agent-modal-title-input')).toHaveValue('Every 15 minutes');
		});

		it('keeps an existing task name when editing with the trigger redesign flag on', async () => {
			enableTriggerRedesignFlag();
			const { getByTestId } = renderModal({ task: makeTask({ name: 'Existing task' }) });
			await syncTitle();

			expect(getByTestId('agent-modal-title-input')).toHaveValue('Existing task');

			await fireEvent.update(getByTestId('agent-task-frequency'), 'hourly');
			await syncTitle();
			expect(getByTestId('agent-modal-title-input')).toHaveValue('Existing task');
		});
	});
});
