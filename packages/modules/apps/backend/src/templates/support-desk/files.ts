import { createAppFiles } from '../shared/app-files';

const appVue = `<script setup>
import { computed, onMounted, ref } from 'vue';
import { n8n } from '@n8n/app-sdk';
import { formatDate, messageOf, runWorkflow } from './helpers.js';

const PRIORITIES = ['low', 'medium', 'high'];
const STATUSES = ['open', 'in_progress', 'resolved'];
const FILTERS = ['all', ...STATUSES];

const view = ref('tickets');
const filter = ref('all');
const tickets = ref([]);
const comments = ref([]);
const selectedId = ref(null);
const loading = ref(true);
const error = ref('');
const user = ref(null);
const form = ref({ subject: '', description: '', priority: 'medium' });
const assigneeDraft = ref('');
const commentDraft = ref('');
const busy = ref(false);

const email = computed(() => user.value?.email ?? '');
const selected = computed(() => tickets.value.find((t) => t.id === selectedId.value) ?? null);
const visible = computed(() =>
	filter.value === 'all' ? tickets.value : tickets.value.filter((t) => t.status === filter.value),
);
const openCount = computed(() => tickets.value.filter((t) => t.status !== 'resolved').length);

async function loadTickets() {
	try {
		const page = await n8n.tables.tickets.list({ sortBy: 'createdAt:desc', take: 100 });
		tickets.value = page.data;
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		loading.value = false;
	}
}

async function loadComments(ticketId) {
	try {
		const page = await n8n.tables.comments.list({
			filter: { filters: [{ columnName: 'ticketId', condition: 'eq', value: ticketId }] },
			sortBy: 'createdAt:asc',
			take: 100,
		});
		// The visitor can pick another ticket while this loads.
		if (selectedId.value === ticketId) comments.value = page.data;
	} catch (e) {
		error.value = messageOf(e);
	}
}

function select(ticket) {
	selectedId.value = ticket.id;
	assigneeDraft.value = ticket.assignee ?? '';
	commentDraft.value = '';
	comments.value = [];
	void loadComments(ticket.id);
}

async function run(client, input, after) {
	busy.value = true;
	error.value = '';
	try {
		await runWorkflow(client, input);
		await after();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		busy.value = false;
	}
}

async function submit() {
	await run(
		n8n.workflows.createTicket,
		{
			subject: form.value.subject.trim(),
			description: form.value.description.trim(),
			requester: email.value,
			priority: form.value.priority,
		},
		async () => {
			form.value = { subject: '', description: '', priority: 'medium' };
			view.value = 'tickets';
			filter.value = 'open';
			await loadTickets();
		},
	);
}

async function update(status) {
	const ticket = selected.value;
	if (!ticket) return;
	await run(
		n8n.workflows.updateTicket,
		{ ticketId: ticket.id, status, assignee: assigneeDraft.value.trim() },
		loadTickets,
	);
}

async function comment() {
	const ticket = selected.value;
	if (!ticket) return;
	await run(
		n8n.workflows.addComment,
		{ ticketId: ticket.id, author: email.value, message: commentDraft.value.trim() },
		async () => {
			commentDraft.value = '';
			await loadComments(ticket.id);
		},
	);
}

onMounted(async () => {
	try {
		user.value = (await n8n.me()).user;
	} catch {
		// The app also works without the visitor's name.
	}
	await loadTickets();
});
</script>

<template>
	<main class="app">
		<header class="header">
			<div>
				<h1>Support desk</h1>
				<p class="muted">{{ openCount }} {{ openCount === 1 ? 'ticket needs' : 'tickets need' }} attention</p>
			</div>
			<nav class="tabs">
				<button :class="{ active: view === 'tickets' }" @click="view = 'tickets'">Tickets</button>
				<button :class="{ active: view === 'new' }" @click="view = 'new'">New ticket</button>
			</nav>
		</header>

		<p v-if="error" class="error" role="alert">{{ error }}</p>

		<form v-if="view === 'new'" class="card form" @submit.prevent="submit">
			<label>
				<span>Subject</span>
				<input v-model="form.subject" required maxlength="120" placeholder="What do you need help with?" />
			</label>
			<label>
				<span>Details</span>
				<textarea v-model="form.description" rows="4" placeholder="Describe the problem and what you tried."></textarea>
			</label>
			<label>
				<span>Priority</span>
				<select v-model="form.priority">
					<option v-for="priority in PRIORITIES" :key="priority">{{ priority }}</option>
				</select>
			</label>
			<button class="primary" type="submit" :disabled="busy || !form.subject.trim()">
				{{ busy ? 'Submitting…' : 'Submit ticket' }}
			</button>
		</form>

		<section v-else>
			<div class="filters">
				<button v-for="f in FILTERS" :key="f" :class="{ active: filter === f }" @click="filter = f">
					{{ f.replace('_', ' ') }}
				</button>
			</div>
			<p v-if="loading" class="muted">Loading…</p>
			<div v-else class="split">
				<ul class="list">
					<li v-if="visible.length === 0" class="muted">No tickets here yet.</li>
					<li
						v-for="ticket in visible"
						:key="ticket.id"
						class="card"
						:class="{ selected: ticket.id === selectedId }"
						@click="select(ticket)"
					>
						<div class="row">
							<h2>{{ ticket.subject }}</h2>
							<span class="badge" :class="ticket.status">{{ ticket.status.replace('_', ' ') }}</span>
						</div>
						<p class="muted">
							<span class="badge" :class="ticket.priority">{{ ticket.priority }}</span>
							From {{ ticket.requester || 'unknown' }}
							<template v-if="ticket.assignee"> · Assigned to {{ ticket.assignee }}</template>
						</p>
					</li>
				</ul>

				<div v-if="selected" class="card">
					<h2>{{ selected.subject }}</h2>
					<p>{{ selected.description }}</p>
					<h3 style="margin-top: 1rem">Handle</h3>
					<label>
						<span>Assignee</span>
						<input v-model="assigneeDraft" placeholder="Email of the person who owns it" />
					</label>
					<div class="actions" style="margin-top: 0.5rem">
						<button
							v-for="status in STATUSES"
							:key="status"
							:class="{ active: selected.status === status }"
							:disabled="busy"
							@click="update(status)"
						>
							{{ status.replace('_', ' ') }}
						</button>
					</div>
					<h3 style="margin-top: 1rem">Comments</h3>
					<div class="thread">
						<p v-if="comments.length === 0" class="muted">No comments yet.</p>
						<div v-for="item in comments" :key="item.id" class="comment">
							<strong>{{ item.author || 'Unknown' }}</strong>
							<span class="muted"> · {{ formatDate(item.createdAt) }}</span>
							<p>{{ item.message }}</p>
						</div>
					</div>
					<form class="form" @submit.prevent="comment">
						<textarea v-model="commentDraft" rows="2" placeholder="Write a reply."></textarea>
						<button class="primary" type="submit" :disabled="busy || !commentDraft.trim()">Add comment</button>
					</form>
				</div>
				<p v-else class="muted">Select a ticket to see its details.</p>
			</div>
		</section>
	</main>
</template>
`;

export const supportDeskFiles = createAppFiles(appVue);
