import './style.css';
import { ARCombatGame, APP_VERSION } from './game.js';
console.log('[AR Combat] ' + APP_VERSION);

const game = new ARCombatGame();
window.__game = game;

// Register PWA Service Worker (skip if ?nosw for automated tests)
const q = new URLSearchParams(window.location.search);
if ('serviceWorker' in navigator && !q.has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
