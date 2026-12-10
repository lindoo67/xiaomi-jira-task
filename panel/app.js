import { mountJiraApp } from '../src/ui/app-view.js';
import { createOrcaBridge } from '../src/ui/rpc.js';

const root = document.getElementById('app');
const app = mountJiraApp({
  root,
  mode: 'panel',
  bridge: createOrcaBridge(globalThis.orca),
});

window.addEventListener('pagehide', () => {
  app.dispose();
});
