import './style.css';
import { ARCombatGame, APP_VERSION, resolvePvpTargetByColor, pickFreeShirtColor, validateHitReport } from './game.js';
import { computeCoverCrop, videoToScreenNorm, screenToVideoNorm, mapBoxToScreen } from './aiDetector.js';
console.log('[AR Combat] ' + APP_VERSION);

const game = new ARCombatGame();
window.__game = game;
// Test/debug hooks for v0.4.0 stabilization helpers
window.__arTest = { resolvePvpTargetByColor, pickFreeShirtColor, validateHitReport, computeCoverCrop, videoToScreenNorm, screenToVideoNorm, mapBoxToScreen };

// Register PWA Service Worker (skip if ?nosw for automated tests)
const q = new URLSearchParams(window.location.search);
if ('serviceWorker' in navigator && !q.has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
