import { computed, nextTick, shallowRef } from 'vue';
import type { GatewayActionsOffer } from '@/features/ai/instanceAi/gatewayActionsOffer';
import { useGatewayActionsCard } from '@/features/ai/instanceAi/composables/useGatewayActionsCard';

vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => ({ currentUserId: 'user-1' }) }));

const readWebPage = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
	tags: [],
};
const findImages = { ...readWebPage, slug: 'n8n-connect-find-images', title: 'Find images' };
const offerFor = (targetId: string): GatewayActionsOffer => ({ targetId, chips: [readWebPage] });

function setup() {
	const offer = shallowRef<GatewayActionsOffer | null>(offerFor('agent-1'));
	const pendingSend = Promise.withResolvers<boolean>();
	const send = vi.fn(async () => await pendingSend.promise);
	const card = useGatewayActionsCard(
		computed(() => offer.value),
		send,
	);
	return { offer, send, pendingSend, ...card };
}

describe('useGatewayActionsCard', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('keeps a dismissed offer hidden after a reload, until another action fits', async () => {
		setup().dismiss();
		await nextTick();

		const { offer, active } = setup();
		expect(active.value).toBeNull();

		offer.value = { targetId: 'agent-1', chips: [readWebPage, findImages] };
		expect(active.value?.chips).toHaveLength(2);

		offer.value = offerFor('agent-2');
		expect(active.value?.targetId).toBe('agent-2');
	});

	it('does not remember an offer that the user added', async () => {
		const { addAll, pendingSend } = setup();
		const click = addAll();
		pendingSend.resolve(true);
		await click;

		expect(setup().active.value?.targetId).toBe('agent-1');
	});

	it('sends once when the user clicks twice, and stays hidden after the send', async () => {
		const { active, addAll, send, pendingSend } = setup();

		const clicks = [addAll(), addAll()];
		expect(active.value).toBeNull();
		pendingSend.resolve(true);
		await Promise.all(clicks);

		expect(send).toHaveBeenCalledOnce();
		expect(active.value).toBeNull();
	});

	it('shows the card again when the send throws', async () => {
		const { active, addAll, pendingSend } = setup();

		const click = addAll();
		pendingSend.reject(new Error('offline'));

		await expect(click).rejects.toThrow('offline');
		expect(active.value?.targetId).toBe('agent-1');
	});

	it('keeps a newer offer dismissed when the send of an older one is refused', async () => {
		const { offer, active, addAll, dismiss, pendingSend } = setup();

		const click = addAll();
		offer.value = offerFor('agent-2');
		dismiss();
		pendingSend.resolve(false);
		await click;

		expect(active.value).toBeNull();
	});
});
