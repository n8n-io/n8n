import { createAppFiles } from '../shared/app-files';

const appVue = `<script setup>
import { computed, onMounted, ref } from 'vue';
import { n8n } from '@n8n/app-sdk';
import { formatDate, messageOf, runWorkflow } from './helpers.js';

const SYSTEMS = ['GitHub', 'Okta', 'Salesforce', 'AWS', 'Jira', 'Slack'];
const LEVELS = ['Read', 'Write', 'Admin'];
const FILTERS = ['all', 'pending', 'approved', 'granted', 'denied'];
const ACTIONS = { requested: 'submitted', approved: 'approved', denied: 'denied', granted: 'granted access for' };

const view = ref('requests');
const filter = ref('all');
const requests = ref([]);
const events = ref([]);
const loading = ref(true);
const error = ref('');
const user = ref(null);
const form = ref({ system: SYSTEMS[0], accessLevel: LEVELS[0], justification: '' });
const submitting = ref(false);
const busyId = ref(null);

const email = computed(() => user.value?.email ?? '');
const visible = computed(() =>
	filter.value === 'all' ? requests.value : requests.value.filter((r) => r.status === filter.value),
);
const pendingCount = computed(() => requests.value.filter((r) => r.status === 'pending').length);

async function load() {
	try {
		const [requestPage, eventPage] = await Promise.all([
			n8n.tables.requests.list({ sortBy: 'createdAt:desc', take: 100 }),
			n8n.tables.events.list({ sortBy: 'createdAt:desc', take: 100 }),
		]);
		requests.value = requestPage.data;
		events.value = eventPage.data;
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
		await runWorkflow(n8n.workflows.submitRequest, {
			requester: email.value,
			system: form.value.system,
			accessLevel: form.value.accessLevel,
			justification: form.value.justification.trim(),
		});
		form.value = { system: SYSTEMS[0], accessLevel: LEVELS[0], justification: '' };
		view.value = 'requests';
		filter.value = 'pending';
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		submitting.value = false;
	}
}

async function act(request, client, input) {
	busyId.value = request.id;
	error.value = '';
	try {
		await runWorkflow(client, input);
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		busyId.value = null;
	}
}

const decide = (request, decision) =>
	act(request, n8n.workflows.decideRequest, {
		requestId: request.id,
		decision,
		reviewer: email.value,
	});
const grant = (request) =>
	act(request, n8n.workflows.markGranted, { requestId: request.id, actor: email.value });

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
				<h1>IT access requests</h1>
				<p class="muted">{{ pendingCount }} waiting for a decision</p>
			</div>
			<nav class="tabs">
				<button :class="{ active: view === 'requests' }" @click="view = 'requests'">Requests</button>
				<button :class="{ active: view === 'new' }" @click="view = 'new'">Request access</button>
				<button :class="{ active: view === 'audit' }" @click="view = 'audit'">Audit log</button>
			</nav>
		</header>

		<p v-if="error" class="error" role="alert">{{ error }}</p>

		<form v-if="view === 'new'" class="card form" @submit.prevent="submit">
			<label>
				<span>System</span>
				<select v-model="form.system">
					<option v-for="system in SYSTEMS" :key="system">{{ system }}</option>
				</select>
			</label>
			<label>
				<span>Access level</span>
				<select v-model="form.accessLevel">
					<option v-for="level in LEVELS" :key="level">{{ level }}</option>
				</select>
			</label>
			<label>
				<span>Why do you need it?</span>
				<textarea v-model="form.justification" rows="3" required placeholder="Explain what you will use it for."></textarea>
			</label>
			<button class="primary" type="submit" :disabled="submitting || !form.justification.trim()">
				{{ submitting ? 'Submitting…' : 'Submit request' }}
			</button>
		</form>

		<section v-else-if="view === 'audit'">
			<p v-if="events.length === 0" class="muted">No activity yet.</p>
			<ul v-else class="list">
				<li v-for="event in events" :key="event.id" class="card row">
					<span>
						<strong>{{ event.actor || 'Unknown' }}</strong> {{ ACTIONS[event.action] ?? event.action }} request #{{ event.requestId }}
					</span>
					<span class="muted">{{ formatDate(event.createdAt) }}</span>
				</li>
			</ul>
		</section>

		<section v-else>
			<div class="filters">
				<button v-for="f in FILTERS" :key="f" :class="{ active: filter === f }" @click="filter = f">{{ f }}</button>
			</div>
			<p v-if="loading" class="muted">Loading…</p>
			<p v-else-if="visible.length === 0" class="muted">No requests here yet.</p>
			<ul v-else class="list">
				<li v-for="request in visible" :key="request.id" class="card">
					<div class="row">
						<h2>{{ request.system }} · {{ request.accessLevel }}</h2>
						<span class="badge" :class="request.status">{{ request.status }}</span>
					</div>
					<p>{{ request.justification }}</p>
					<p class="muted">
						From {{ request.requester || 'unknown' }}
						<template v-if="request.reviewer"> · Reviewed by {{ request.reviewer }}</template>
					</p>
					<div v-if="request.status === 'pending'" class="actions">
						<button class="primary" :disabled="busyId === request.id" @click="decide(request, 'approved')">Approve</button>
						<button :disabled="busyId === request.id" @click="decide(request, 'denied')">Deny</button>
					</div>
					<div v-else-if="request.status === 'approved'" class="actions">
						<button class="primary" :disabled="busyId === request.id" @click="grant(request)">Mark as granted</button>
					</div>
				</li>
			</ul>
		</section>
	</main>
</template>
`;

export const itAccessRequestFiles = createAppFiles(appVue);
