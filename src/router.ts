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
    { path: '/breakdown/:id', name: 'plan', component: PlanEditorView, props: true },
    { path: '/breakdown/:id/view', name: 'view', component: PlanWatchView, props: true },
    { path: '/breakdown/:id/print', name: 'print', component: PlanPrintView, props: true, meta: { bare: true } },
    // Links from before breakdowns were called that.
    { path: '/plan/:rest(.*)', redirect: to => ({ path: `/breakdown/${String(to.params.rest)}`, query: to.query }) },
    { path: '/library', name: 'library', component: LibraryView, meta: { title: 'Pattern library' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})
