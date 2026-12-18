import './style.css';
import { ARCombatGame } from './game.js';

const game = new ARCombatGame();
window.__game = game;

// Register PWA Service Worker (skip if ?nosw for automated tests)
const q = new URLSearchParams(window.location.search);
if ('serviceWorker' in navigator && !q.has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
