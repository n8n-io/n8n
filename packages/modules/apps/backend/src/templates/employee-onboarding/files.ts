import { createAppFiles } from '../shared/app-files';

const appVue = `<script setup>
import { computed, onMounted, ref } from 'vue';
import { n8n } from '@n8n/app-sdk';
import { messageOf, runWorkflow } from './helpers.js';

const view = ref('onboardings');
const onboardings = ref([]);
const tasks = ref([]);
const loading = ref(true);
const error = ref('');
const form = ref({ employee: '', role: '', manager: '', startDate: '' });
const submitting = ref(false);
const busyTaskId = ref(null);

const cards = computed(() =>
	onboardings.value.map((onboarding) => {
		const own = tasks.value.filter((task) => task.onboardingId === onboarding.id);
		const done = own.filter((task) => task.done).length;
		const teams = [...new Set(own.map((task) => task.team))].map((team) => ({
			team,
			tasks: own.filter((task) => task.team === team),
		}));
		return { onboarding, teams, done, total: own.length };
	}),
);

async function load() {
	try {
		const [onboardingPage, taskPage] = await Promise.all([
			n8n.tables.onboardings.list({ sortBy: 'createdAt:desc', take: 100 }),
			n8n.tables.tasks.list({ sortBy: 'id:asc', take: 250 }),
		]);
		onboardings.value = onboardingPage.data;
		tasks.value = taskPage.data;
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
		await runWorkflow(n8n.workflows.startOnboarding, {
			employee: form.value.employee.trim(),
			role: form.value.role.trim(),
			manager: form.value.manager.trim(),
			startDate: form.value.startDate,
		});
		form.value = { employee: '', role: '', manager: '', startDate: '' };
		view.value = 'onboardings';
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		submitting.value = false;
	}
}

async function toggle(task) {
	busyTaskId.value = task.id;
	error.value = '';
	try {
		await runWorkflow(n8n.workflows.setTaskDone, { taskId: task.id, done: !task.done });
		await load();
	} catch (e) {
		error.value = messageOf(e);
	} finally {
		busyTaskId.value = null;
	}
}

onMounted(load);
</script>

<template>
	<main class="app">
		<header class="header">
			<div>
				<h1>Employee onboarding</h1>
				<p class="muted">{{ onboardings.length }} {{ onboardings.length === 1 ? 'onboarding' : 'onboardings' }}</p>
			</div>
			<nav class="tabs">
				<button :class="{ active: view === 'onboardings' }" @click="view = 'onboardings'">Onboardings</button>
				<button :class="{ active: view === 'new' }" @click="view = 'new'">New hire</button>
			</nav>
		</header>

		<p v-if="error" class="error" role="alert">{{ error }}</p>

		<form v-if="view === 'new'" class="card form" @submit.prevent="submit">
			<label>
				<span>Employee</span>
				<input v-model="form.employee" required maxlength="120" placeholder="Sam Rivera" />
			</label>
			<label>
				<span>Role</span>
				<input v-model="form.role" required placeholder="Support engineer" />
			</label>
			<label>
				<span>Manager</span>
				<input v-model="form.manager" placeholder="Email of the manager" />
			</label>
			<label>
				<span>Start date</span>
				<input v-model="form.startDate" type="date" />
			</label>
			<button class="primary" type="submit" :disabled="submitting || !form.employee.trim() || !form.role.trim()">
				{{ submitting ? 'Starting…' : 'Start onboarding' }}
			</button>
		</form>

		<section v-else>
			<p v-if="loading" class="muted">Loading…</p>
			<p v-else-if="cards.length === 0" class="muted">No onboardings yet. Add a new hire to start.</p>
			<ul v-else class="list">
				<li v-for="card in cards" :key="card.onboarding.id" class="card">
					<div class="row">
						<h2>{{ card.onboarding.employee }} · {{ card.onboarding.role }}</h2>
						<span class="badge" :class="card.done === card.total && card.total > 0 ? 'active' : 'pending'">
							{{ card.done }} of {{ card.total }} done
						</span>
					</div>
					<p class="muted">
						<template v-if="card.onboarding.startDate">Starts {{ card.onboarding.startDate }}</template>
						<template v-if="card.onboarding.manager"> · Manager {{ card.onboarding.manager }}</template>
					</p>
					<div class="progress">
						<div :style="{ width: card.total ? (card.done / card.total) * 100 + '%' : '0%' }"></div>
					</div>
					<div v-for="group in card.teams" :key="group.team">
						<h3 style="margin-top: 0.75rem">{{ group.team }}</h3>
						<label v-for="task in group.tasks" :key="task.id" class="task" :class="{ done: task.done }" style="display: flex">
							<input type="checkbox" :checked="task.done" :disabled="busyTaskId === task.id" @change="toggle(task)" />
							<span>{{ task.title }}</span>
						</label>
					</div>
				</li>
			</ul>
		</section>
	</main>
</template>
`;

export const employeeOnboardingFiles = createAppFiles(appVue);
