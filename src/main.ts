import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { loadStore } from './composables/store'
import './styles.css'

void loadStore()
createApp(App).use(router).mount('#app')
