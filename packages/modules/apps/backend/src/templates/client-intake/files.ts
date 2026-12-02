import { createAppFiles } from '../shared/app-files';

const appVue = `<script setup>
import { computed, onMounted, ref } from 'vue';
import { n8n } from '@n8n/app-sdk';
import { messageOf, runWorkflow } from './helpers.js';

const STAGES = ['new', 'contacted', 'onboarding', 'active', 'declined'];
const SERVICES = ['Consulting', 'Implementation', 'Support plan', 'Training'];

const view = ref('pipeline');
const clients = ref([]);
const loading = ref(true);
const error = ref('');
const user = ref(null);
const form = ref({ company: '', contactName: '', contactEmail: '', service: SERVICES[0], notes: '' });
const submitting = ref(false);
const busyId = ref(null);

const email = computed(() => user.value?.email ?? '');
const columns = computed(() =>
	STAGES.map((stage) => ({ stage, items: clients.value.filter((c) => c.status === stage) })),
);

async function load() {
	try {
		const page = await n8n.tables.clients.list({ sortBy: 'createdAt:desc', take: 200 });
		clients.value = page.data;
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		loading.value = false;
	}
}

async function submit() {
	submitting.value = true;
	error.value = '';
	try {
		await runWorkflow(n8n.workflows.submitIntake, {
			company: form.value.company.trim(),
			contactName: form.value.contactName.trim(),
			contactEmail: form.value.contactEmail.trim(),
			service: form.value.service,
			notes: form.value.notes.trim(),
		});
		form.value = { company: '', contactName: '', contactEmail: '', service: SERVICES[0], notes: '' };
		view.value = 'pipeline';
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		submitting.value = false;
	}
}

async function change(client, changes) {
	busyId.value = client.id;
	error.value = '';
	try {
		await runWorkflow(n8n.workflows.updateClient, {
			clientId: client.id,
			status: changes.status ?? client.status,
			owner: changes.owner ?? client.owner ?? '',
		});
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		busyId.value = null;
	}
}

onMounted(async () => {
	try {
		user.value = (await n8n.me()).user;
	} catch {
		// The app also works without the visitor's name.
	}
	await load();
});
</script>

<template>
	<main class="app">
		<header class="header">
			<div>
				<h1>Client intake</h1>
				<p class="muted">{{ clients.length }} {{ clients.length === 1 ? 'client' : 'clients' }} in the pipeline</p>
			</div>
			<nav class="tabs">
				<button :class="{ active: view === 'pipeline' }" @click="view = 'pipeline'">Pipeline</button>
				<button :class="{ active: view === 'new' }" @click="view = 'new'">New client</button>
			</nav>
		</header>

		<p v-if="error" class="error" role="alert">{{ error }}</p>

		<form v-if="view === 'new'" class="card form" @submit.prevent="submit">
			<label>
				<span>Company</span>
				<input v-model="form.company" required maxlength="120" placeholder="Acme Corp" />
			</label>
			<label>
				<span>Contact name</span>
				<input v-model="form.contactName" required placeholder="Jordan Lee" />
			</label>
			<label>
				<span>Contact email</span>
				<input v-model="form.contactEmail" type="email" required placeholder="jordan@example.com" />
			</label>
			<label>
				<span>Service</span>
				<select v-model="form.service">
					<option v-for="service in SERVICES" :key="service">{{ service }}</option>
				</select>
			</label>
			<label>
				<span>Notes</span>
				<textarea v-model="form.notes" rows="3" placeholder="Anything the team should know."></textarea>
			</label>
			<button
				class="primary"
				type="submit"
				:disabled="submitting || !form.company.trim() || !form.contactName.trim() || !form.contactEmail.trim()"
			>
				{{ submitting ? 'Submitting…' : 'Add client' }}
			</button>
		</form>

		<section v-else>
			<p v-if="loading" class="muted">Loading…</p>
			<div v-else class="board">
				<div v-for="column in columns" :key="column.stage" class="column">
					<h3>{{ column.stage }} · {{ column.items.length }}</h3>
					<div v-for="client in column.items" :key="client.id" class="card">
						<h2>{{ client.company }}</h2>
						<p class="muted">{{ client.contactName }} · {{ client.contactEmail }}</p>
						<p class="muted">{{ client.service }}</p>
						<p v-if="client.notes">{{ client.notes }}</p>
						<p class="muted">Owner: {{ client.owner || 'unassigned' }}</p>
						<label style="margin-top: 0.5rem">
							<span>Move to</span>
							<select
								:value="client.status"
								:disabled="busyId === client.id"
								@change="change(client, { status: $event.target.value })"
							>
								<option v-for="stage in STAGES" :key="stage" :value="stage">{{ stage }}</option>
							</select>
						</label>
						<div v-if="client.owner !== email && email" class="actions" style="margin-top: 0.5rem">
							<button :disabled="busyId === client.id" @click="change(client, { owner: email })">Take it</button>
						</div>
					</div>
				</div>
			</div>
		</section>
	</main>
</template>
`;

export const clientIntakeFiles = createAppFiles(appVue);
