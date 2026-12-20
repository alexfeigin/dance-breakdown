import { createRouter, createWebHashHistory } from 'vue-router'
import PlansView from './views/PlansView.vue'
import PlanEditorView from './views/PlanEditorView.vue'
import PlanPrintView from './views/PlanPrintView.vue'
import PlanWatchView from './views/PlanWatchView.vue'
import LibraryView from './views/LibraryView.vue'

// Hash history so the built app works from any static host (or a local file server).
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'plans', component: PlansView, meta: { title: 'Breakdowns' } },
    { path: '/plan/:id', name: 'plan', component: PlanEditorView, props: true },
    { path: '/plan/:id/view', name: 'view', component: PlanWatchView, props: true },
    { path: '/plan/:id/print', name: 'print', component: PlanPrintView, props: true, meta: { bare: true } },
    { path: '/library', name: 'library', component: LibraryView, meta: { title: 'Pattern library' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})
