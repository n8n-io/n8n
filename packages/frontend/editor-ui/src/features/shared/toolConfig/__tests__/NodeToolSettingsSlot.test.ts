import type { SlotNodeToolSettingsInstance } from '@n8n/frontend-module-sdk';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';
import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { defineComponent, h, inject, nextTick, onBeforeUnmount, ref, type Ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { ParameterInputModalContextKey } from '@/app/constants/injectionKeys';
import { useUIStore } from '@/app/stores/ui.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import NodeToolSettingsSlot from '@/features/shared/toolConfig/NodeToolSettingsSlot.vue';

const mockRoute = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const restricted = vi.hoisted(() => ({ value: false }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => mockRoute,
}));

vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => {
	const { computed, defineComponent: define } = await import('vue');
	return {
		...(await importOriginal<typeof import('@n8n/frontend-module-type-availability-policies')>()),
		useTypeAvailability: vi.fn(),
		useNodeTypeRestriction: () => ({
			isRestricted: computed(() => restricted.value),
			restriction: computed(() => undefined),
		}),
		RestrictedTypeCallout: define({
			props: ['typeName'],
			template: '<div data-test-id="restricted-callout">{{ typeName }}</div>',
		}),
	};
});

const node: INode = {
	id: 'node-1',
	name: 'Slack',
	type: 'n8n-nodes-base.slackTool',
	typeVersion: 2.2,
	position: [0, 0],
	parameters: {},
};

const nodeTypeDescription = { name: 'n8n-nodes-base.slackTool' } as INodeTypeDescription;

let receivedProps: Record<string, unknown> = {};
let receivedModalContext: { openDialogs: Ref<Set<string>>; appendTo: string } | undefined;
const handleChangeName = vi.fn();

const AgentToolConfigNodeContentStub = defineComponent({
	name: 'AgentToolConfigNodeContent',
	props: [
		'initialNode',
		'existingToolNames',
		'projectId',
		'hiddenParameters',
		'parameterIssues',
		'fromAiDisabledParameters',
		'readOnly',
	],
	emits: ['update:valid', 'update:node-name', 'update:node'],
	setup(props, { expose }) {
		receivedProps = { ...props };
		receivedModalContext = inject(ParameterInputModalContextKey, undefined);
		const projectsStore = useProjectsStore();
		onBeforeUnmount(() => projectsStore.setCurrentProject(null));
		expose({
			getNode: () => node,
			getNodeTypeDescription: () => nodeTypeDescription,
			handleChangeName,
		});
		return { node };
	},
	template: `<div>
		<button data-test-id="emit-valid" @click="$emit('update:valid', true)" />
		<button data-test-id="emit-name" @click="$emit('update:node-name', 'Post to Slack')" />
		<button data-test-id="emit-node" @click="$emit('update:node', node)" />
	</div>`,
});

const stubs = { AgentToolConfigNodeContent: AgentToolConfigNodeContentStub };
const renderComponent = createComponentRenderer(NodeToolSettingsSlot, { global: { stubs } });

describe('NodeToolSettingsSlot', () => {
	beforeEach(() => {
		receivedProps = {};
		receivedModalContext = undefined;
		handleChangeName.mockClear();
		mockRoute.params = {};
		restricted.value = false;
		createTestingPinia({ stubActions: false });
	});

	it('renders the agent builder node tool panel with the given props', () => {
		renderComponent({
			props: {
				initialNode: node,
				existingToolNames: ['other_tool'],
				projectId: 'project-1',
				hiddenParameters: ['toolDescription'],
				fromAiDisabledParameters: ['channel'],
				readOnly: true,
			},
		});

		expect(receivedProps).toMatchObject({
			initialNode: node,
			existingToolNames: ['other_tool'],
			projectId: 'project-1',
			hiddenParameters: ['toolDescription'],
			fromAiDisabledParameters: ['channel'],
			readOnly: true,
		});
	});

	it('shows the restricted callout, locks the panel, and reports the restriction', () => {
		restricted.value = true;
		const { getByTestId, emitted } = renderComponent({ props: { initialNode: node } });

		expect(getByTestId('restricted-callout')).toBeInTheDocument();
		expect(receivedProps.readOnly).toBe(true);
		expect(emitted()['update:restricted']).toEqual([[true]]);
	});

	it('forwards node, name and validity events', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { initialNode: node } });

		await fireEvent.click(getByTestId('emit-valid'));
		await fireEvent.click(getByTestId('emit-name'));
		await fireEvent.click(getByTestId('emit-node'));

		expect(emitted()['update:valid']).toEqual([[true]]);
		expect(emitted()['update:node-name']).toEqual([['Post to Slack']]);
		expect(emitted()['update:node']).toEqual([[node]]);
	});

	it('exposes the node, its type and the rename on a template ref', () => {
		const slotRef = ref<SlotNodeToolSettingsInstance | null>(null);
		const Host = defineComponent({
			setup: () => () => h(NodeToolSettingsSlot, { ref: slotRef, initialNode: node }),
		});
		createComponentRenderer(Host, { global: { stubs } })();

		expect(slotRef.value?.getNode()).toBe(node);
		expect(slotRef.value?.getNodeTypeDescription()).toBe(nodeTypeDescription);
		slotRef.value?.handleChangeName('post_to_slack');
		expect(handleChangeName).toHaveBeenCalledWith('post_to_slack');
	});

	it('reports when a parameter editor opens and closes', async () => {
		const { emitted } = renderComponent({ props: { initialNode: node } });

		expect(receivedModalContext?.appendTo).toBe('body');
		receivedModalContext?.openDialogs.value.add('expression-1');
		await nextTick();
		receivedModalContext?.openDialogs.value.delete('expression-1');
		await nextTick();

		expect(emitted()['update:nested-dialog-open']).toEqual([[true], [false]]);
	});

	it('reuses the parameter editor context of an ancestor dialog', async () => {
		const ancestorDialogs = ref(new Set<string>());
		const { emitted } = renderComponent({
			props: { initialNode: node },
			global: {
				provide: {
					[ParameterInputModalContextKey as symbol]: {
						openDialogs: ancestorDialogs,
						appendTo: 'body',
					},
				},
			},
		});

		expect(receivedModalContext?.openDialogs).toBe(ancestorDialogs);
		ancestorDialogs.value.add('text-edit-1');
		await nextTick();

		expect(emitted()['update:nested-dialog-open']).toEqual([[true]]);
	});

	it('reports when the credential edit modal opens and closes', async () => {
		const { emitted } = renderComponent({ props: { initialNode: node } });
		const uiStore = useUIStore();

		uiStore.openModal(CREDENTIAL_EDIT_MODAL_KEY);
		await nextTick();
		uiStore.closeModal(CREDENTIAL_EDIT_MODAL_KEY);
		await nextTick();

		expect(emitted()['update:nested-dialog-open']).toEqual([[true], [false]]);
	});

	it('reports that the nested dialog closed when it unmounts with one open', async () => {
		const onNestedDialogOpen = vi.fn();
		const { unmount } = renderComponent({
			props: { initialNode: node, 'onUpdate:nested-dialog-open': onNestedDialogOpen },
		});

		receivedModalContext?.openDialogs.value.add('expression-1');
		await nextTick();
		unmount();

		expect(onNestedDialogOpen.mock.calls).toEqual([[true], [false]]);
	});

	it('keeps the current project of the page when it unmounts', () => {
		const projectsStore = useProjectsStore();
		const pageProject = { id: 'page-project', name: 'Marketing' } as Project;
		projectsStore.setCurrentProject(pageProject);
		mockRoute.params = { projectId: 'page-project' };
		const { unmount } = renderComponent({
			props: { initialNode: node, projectId: 'page-project' },
		});

		unmount();

		expect(projectsStore.currentProject).toEqual(pageProject);
	});

	it('does not bring the project back when the route left the project', () => {
		const projectsStore = useProjectsStore();
		projectsStore.setCurrentProject({ id: 'page-project', name: 'Marketing' } as Project);
		mockRoute.params = { projectId: 'page-project' };
		const { unmount } = renderComponent({
			props: { initialNode: node, projectId: 'page-project' },
		});

		mockRoute.params = {};
		unmount();

		expect(projectsStore.currentProject).toBeNull();
	});
});
