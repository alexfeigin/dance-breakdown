import { createRouter, createWebHashHistory } from 'vue-router'
import BreakdownsView from './views/BreakdownsView.vue'
import BreakdownEditorView from './views/BreakdownEditorView.vue'
import BreakdownPrintView from './views/BreakdownPrintView.vue'
import BreakdownWatchView from './views/BreakdownWatchView.vue'
import BreakdownCutView from './views/BreakdownCutView.vue'
import DriveView from './views/DriveView.vue'
import TrashView from './views/TrashView.vue'
import LibraryView from './views/LibraryView.vue'

// Hash history so the built app works from any static host (or a local file server).
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'breakdowns', component: BreakdownsView, meta: { title: 'Breakdowns' } },
    { path: '/breakdown/:id', name: 'breakdown', component: BreakdownEditorView, props: true },
    { path: '/breakdown/:id/view', name: 'view', component: BreakdownWatchView, props: true },
    { path: '/breakdown/:id/cut', name: 'cut', component: BreakdownCutView, props: true, meta: { title: 'Cutting times' } },
    { path: '/breakdown/:id/print', name: 'print', component: BreakdownPrintView, props: true, meta: { bare: true } },
    // Links from before Breakdowns were called that: the old path really is /plan/.
    { path: '/plan/:rest(.*)', redirect: to => ({ path: `/breakdown/${String(to.params.rest)}`, query: to.query }) },
    // One record, so moving between a Drive Breakdown and its handout keeps the page and its unsaved edits.
    { path: '/drive/:fileId/:screen(print)?', name: 'drive', component: DriveView, props: true },
    { path: '/library', name: 'library', component: LibraryView, meta: { title: 'Move Library' } },
    { path: '/trash', name: 'trash', component: TrashView, meta: { title: 'Trash' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})
