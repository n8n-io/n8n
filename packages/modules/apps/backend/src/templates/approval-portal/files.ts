import type { AppFiles } from '../../storage/app-version-stores';

// Plain JavaScript, so the app builds with the scaffold dependencies and no type step.
const appVue = `<script setup>
import { computed, onMounted, ref } from 'vue';
import { n8n } from '@n8n/app-sdk';

const FILTERS = ['all', 'pending', 'approved', 'rejected'];

const view = ref('requests');
const filter = ref('all');
const requests = ref([]);
const loading = ref(true);
const error = ref('');
const user = ref(null);
const form = ref({ title: '', details: '' });
const submitting = ref(false);
const decidingId = ref(null);

const visible = computed(() =>
	filter.value === 'all' ? requests.value : requests.value.filter((r) => r.status === filter.value),
);
const pendingCount = computed(() => requests.value.filter((r) => r.status === 'pending').length);

function messageOf(e) {
	return e instanceof Error ? e.message : 'Something went wrong.';
}

async function runWorkflow(client, input) {
	const result = await client.run(input);
	if (result.status !== 'success') throw new Error(result.error ?? 'The workflow did not finish.');
}

async function load() {
	try {
		const page = await n8n.tables.requests.list({ sortBy: 'createdAt:desc', take: 100 });
		requests.value = page.data;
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
			title: form.value.title.trim(),
			details: form.value.details.trim(),
			requester: user.value?.email ?? '',
		});
		form.value = { title: '', details: '' };
		view.value = 'requests';
		filter.value = 'pending';
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		submitting.value = false;
	}
}

async function decide(request, decision) {
	decidingId.value = request.id;
	error.value = '';
	try {
		await runWorkflow(n8n.workflows.decideRequest, { requestId: request.id, decision });
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		decidingId.value = null;
	}
}

onMounted(async () => {
	try {
		user.value = (await n8n.me()).user;
	} catch {
		// The portal also works without the visitor's name.
	}
	await load();
});
</script>

<template>
	<main class="app">
		<header class="header">
			<div>
				<h1>Approval portal</h1>
				<p class="muted">{{ pendingCount }} waiting for a decision</p>
			</div>
			<nav class="tabs">
				<button :class="{ active: view === 'requests' }" @click="view = 'requests'">Requests</button>
				<button :class="{ active: view === 'new' }" @click="view = 'new'">New request</button>
			</nav>
		</header>

		<p v-if="error" class="error" role="alert">{{ error }}</p>

		<form v-if="view === 'new'" class="card form" @submit.prevent="submit">
			<label>
				<span>Title</span>
				<input v-model="form.title" required maxlength="120" placeholder="What do you need approved?" />
			</label>
			<label>
				<span>Details</span>
				<textarea v-model="form.details" rows="4" placeholder="Add the context a reviewer needs."></textarea>
			</label>
			<button class="primary" type="submit" :disabled="submitting || !form.title.trim()">
				{{ submitting ? 'Submitting…' : 'Submit request' }}
			</button>
		</form>

		<section v-else>
			<div class="filters">
				<button v-for="f in FILTERS" :key="f" :class="{ active: filter === f }" @click="filter = f">
					{{ f }}
				</button>
			</div>
			<p v-if="loading" class="muted">Loading…</p>
			<p v-else-if="visible.length === 0" class="muted">No requests here yet.</p>
			<ul v-else class="list">
				<li v-for="request in visible" :key="request.id" class="card">
					<div class="row">
						<h2>{{ request.title }}</h2>
						<span class="badge" :class="request.status">{{ request.status }}</span>
					</div>
					<p v-if="request.details">{{ request.details }}</p>
					<p class="muted">From {{ request.requester || 'unknown' }}</p>
					<div v-if="request.status === 'pending'" class="actions">
						<button class="primary" :disabled="decidingId === request.id" @click="decide(request, 'approved')">
							Approve
						</button>
						<button :disabled="decidingId === request.id" @click="decide(request, 'rejected')">
							Reject
						</button>
					</div>
				</li>
			</ul>
		</section>
	</main>
</template>
`;

const styleCss = `:root {
	font-family: system-ui, sans-serif;
	color: #202020;
	background: #f6f6f8;
	--border: #dcdce2;
	--accent: #ff6d5a;
	--muted: #6b6b76;
}
* { box-sizing: border-box; }
body { margin: 0; }
.app { max-width: 44rem; margin: 0 auto; padding: 2rem 1rem; }
.header { display: flex; justify-content: space-between; align-items: flex-end; gap: 1rem; margin-bottom: 1.5rem; }
h1 { margin: 0; font-size: 1.5rem; }
h2 { margin: 0; font-size: 1rem; }
.muted { color: var(--muted); margin: 0.25rem 0 0; font-size: 0.875rem; }
.tabs, .filters, .actions { display: flex; gap: 0.5rem; }
.filters { margin-bottom: 1rem; }
button { font: inherit; padding: 0.4rem 0.9rem; border: 1px solid var(--border); border-radius: 0.5rem; background: #fff; cursor: pointer; }
button.active { border-color: var(--accent); color: var(--accent); }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: 0.5; cursor: default; }
.card { background: #fff; border: 1px solid var(--border); border-radius: 0.75rem; padding: 1rem; }
.list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
.form { display: grid; gap: 1rem; }
label { display: grid; gap: 0.35rem; font-size: 0.875rem; }
input, textarea { font: inherit; padding: 0.5rem 0.7rem; border: 1px solid var(--border); border-radius: 0.5rem; }
.badge { display: inline-block; padding: 0.1rem 0.6rem; border-radius: 999px; font-size: 0.75rem; background: #eee; }
.badge.pending { background: #fff3cd; }
.badge.approved { background: #d4f4dd; }
.badge.rejected { background: #fde0e0; }
.filters button::first-letter, .badge::first-letter { text-transform: uppercase; }
.error { padding: 0.6rem 0.9rem; border-radius: 0.5rem; background: #fde0e0; color: #8a1f1f; }
`;

/** The source files that replace the blank scaffold files with the same path. */
export const approvalPortalFiles: AppFiles = new Map([
	['src/App.vue', Buffer.from(appVue)],
	['src/style.css', Buffer.from(styleCss)],
]);
