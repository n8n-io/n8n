import { createPinia, setActivePinia } from 'pinia';

import {
	DEFAULT_SUBCATEGORY,
	REGULAR_NODE_CREATOR_VIEW,
	TRIGGER_NODE_CREATOR_VIEW,
} from '@/app/constants';
import {
	mockActionCreateElement,
	mockSimplifiedNodeType,
	mockSubcategoryCreateElement,
} from '@/features/shared/nodeCreator/__tests__/utils';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { useTriggerPickerScheduleFirstStore } from '@/experiments/triggerPickerScheduleFirst/stores/triggerPickerScheduleFirst.store'; // Experiment cleanup (P-GROX-1969 trigger picker schedule first)
import { useViewStacks } from './useViewStacks';

const mockDocumentStoreState = {
	allNodes: [],
	workflowTriggerNodes: [],
	aiNodes: [],
	getExpressionHandler: () => null,
};
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockDocumentStoreState,
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
	injectWorkflowDocumentStore: () => ({ value: mockDocumentStoreState }),
}));

const TRIGGER_NAME = 'n8n-nodes-base.acmeTrigger';

describe('useViewStacks', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('does not accumulate forceIncludeNodes when the same stack is opened twice', () => {
		const nodeCreatorStore = useNodeCreatorStore();
		nodeCreatorStore.setMergeNodes([
			mockSimplifiedNodeType({ name: 'nodeA' }),
			mockSimplifiedNodeType({ name: 'nodeB' }),
		]);

		const viewStacks = useViewStacks();
		const openStack = () =>
			viewStacks.pushViewStack(
				{
					subcategory: DEFAULT_SUBCATEGORY,
					title: 'Subcategory',
					forceIncludeNodes: ['nodeB'],
				},
				{ resetStacks: true },
			);

		openStack();
		const firstOpen = viewStacks.activeViewStack.items?.map((item) => item.key);

		openStack();
		const secondOpen = viewStacks.activeViewStack.items?.map((item) => item.key);

		expect(secondOpen).toEqual(firstOpen);
	});

	describe('trigger name in a subcategory', () => {
		beforeEach(() => {
			const nodeCreatorStore = useNodeCreatorStore();
			nodeCreatorStore.setMergeNodes([
				mockSimplifiedNodeType({
					name: TRIGGER_NAME,
					displayName: 'Acme Trigger',
					group: ['trigger'],
				}),
			]);
			nodeCreatorStore.setActions({
				[TRIGGER_NAME]: [
					mockActionCreateElement().properties,
					mockActionCreateElement().properties,
				],
			});
		});

		function openAppTriggerSubcategory() {
			const viewStacks = useViewStacks();
			viewStacks.pushViewStack(
				viewStacks.subcategoryStack(
					{
						...mockSubcategoryCreateElement({ title: 'App Trigger Nodes' }),
						key: DEFAULT_SUBCATEGORY,
					},
					TRIGGER_NODE_CREATOR_VIEW,
				),
			);

			return viewStacks.activeViewStack.baselineItems?.flatMap((item) =>
				item.type === 'node' ? [item.properties.displayName] : [],
			);
		}

		it('drops "Trigger" from the name when the trigger is allowed', () => {
			mockRestrictedNodeTypes();

			expect(openAppTriggerSubcategory()).toEqual(['Acme']);
		});

		it('keeps the full name when the app node of the trigger is restricted', () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.acme': 'instance' });

			expect(openAppTriggerSubcategory()).toEqual(['Acme Trigger']);
		});

		it('keeps the full name when the trigger is restricted', () => {
			mockRestrictedNodeTypes({ [TRIGGER_NAME]: 'instance' });

			expect(openAppTriggerSubcategory()).toEqual(['Acme Trigger']);
		});
	});

	// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
	describe('trigger picker exposure', () => {
		it('counts the exposure when the trigger list is shown', () => {
			const trackExposed = vi.spyOn(useTriggerPickerScheduleFirstStore(), 'trackExposed');
			const viewStacks = useViewStacks();

			const triggerStack = viewStacks.viewStackByKey(TRIGGER_NODE_CREATOR_VIEW);
			expect(trackExposed).not.toHaveBeenCalled();

			viewStacks.pushViewStack(triggerStack!, { resetStacks: true });
			expect(trackExposed).toHaveBeenCalledTimes(1);
		});

		it('does not count the exposure when only the regular list is shown', () => {
			const trackExposed = vi.spyOn(useTriggerPickerScheduleFirstStore(), 'trackExposed');
			const viewStacks = useViewStacks();

			// The regular list has an "Add another trigger" entry, which builds the trigger view
			viewStacks.pushViewStack(viewStacks.viewStackByKey(REGULAR_NODE_CREATOR_VIEW)!, {
				resetStacks: true,
			});
			void viewStacks.activeViewStack.items;

			expect(trackExposed).not.toHaveBeenCalled();
		});
	});
	// EOF Experiment cleanup
});
