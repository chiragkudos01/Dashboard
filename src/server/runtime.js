import { createStore } from './store.js';

const storePromise = createStore();

export function getStore() {
  return storePromise;
}
