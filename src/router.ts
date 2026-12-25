import { ref } from 'vue'
import { createRouter, createWebHashHistory, isNavigationFailure, NavigationFailureType } from 'vue-router'

const Home = () => import('./pages/Home.vue')
const Control = () => import('./pages/Timing.vue')
const Analysis = () => import('./pages/Analysis.vue')

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', component: Home, name: '首页' },
    { path: '/control', component: Control, name: '智能配时' },
    { path: '/data', redirect: { path: '/analysis', query: {} } },
    { path: '/analysis', component: Analysis, name: '成果分析' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

export const pendingPage = ref('')
export const pageFailed = ref(false)
router.beforeEach(to => {
  pageFailed.value = false
  pendingPage.value = String(to.name ?? '')
})
router.afterEach((_to, _from, failure) => {
  if (!isNavigationFailure(failure, NavigationFailureType.cancelled)) pendingPage.value = ''
})
router.onError(error => {
  console.error(error)
  pendingPage.value = ''
  pageFailed.value = true
})
