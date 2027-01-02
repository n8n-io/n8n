import { computed, defineComponent } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { EditorEnabledFeaturesKey } from '@/app/constants/injectionKeys';
import { usePastRunRestrictions } from './usePastRunRestrictions';

const pastRunProvide = (
	blockedNodeTypes: string[] = [],
	blockedCredentialTypes: string[] = [],
) => ({
	[EditorEnabledFeaturesKey as symbol]: computed(() => ({
		pastRun: { blockedNodeTypes, blockedCredentialTypes },
	})),
});

let result: ReturnType<typeof usePastRunRestrictions>;

const TestComponent = defineComponent({
	setup() {
		result = usePastRunRestrictions();
		return () => null;
	},
});

const renderComponent = createComponentRenderer(TestComponent, {
	global: { plugins: [createTestingPinia()] },
});

describe('usePastRunRestrictions', () => {
	it('reports no hint when the host shows no past run', () => {
		renderComponent();

		expect(result.nodeTypeAsHint('n8n-nodes-base.slack')).toBe(false);
		expect(result.credentialTypeAsHint('slackApi')).toBe(false);
	});

	it('reports a hint for every type when the run blocked none', () => {
		renderComponent({ global: { provide: pastRunProvide() } });

		expect(result.nodeTypeAsHint('n8n-nodes-base.slack')).toBe(true);
		expect(result.credentialTypeAsHint('slackApi')).toBe(true);
	});

	it('reports no hint for a node type that the run was blocked for', () => {
		renderComponent({ global: { provide: pastRunProvide(['n8n-nodes-base.slack']) } });

		expect(result.nodeTypeAsHint('n8n-nodes-base.slack')).toBe(false);
		expect(result.nodeTypeAsHint('n8n-nodes-base.gmail')).toBe(true);
	});

	it('reports no hint for a credential type that the run was blocked for', () => {
		renderComponent({ global: { provide: pastRunProvide([], ['slackApi']) } });

		expect(result.credentialTypeAsHint('slackApi')).toBe(false);
		expect(result.credentialTypeAsHint('gmailOAuth2')).toBe(true);
	});

	it('reports no hint for an empty type', () => {
		renderComponent({ global: { provide: pastRunProvide() } });

		expect(result.nodeTypeAsHint(undefined)).toBe(false);
		expect(result.nodeTypeAsHint('')).toBe(false);
	});
});
