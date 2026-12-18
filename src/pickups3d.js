import * as THREE from 'three';
import { PICKUP_TYPES, PICKUP_HOVER_SEC, PICKUP_RESPAWN_MS } from './config.js';
import { createWeaponMaterials } from './pbrTextures.js';
import { cloneWeaponForPickup, loadAllWeaponGLBs, getGlowTexture } from './modelLoader.js';
import { buildWeaponModel } from './weapons3d.js';

function makeLabelSprite(text, accentHex) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(10, 14, 22, 0.78)';
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(10, 8, 236, 48, 24);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(1.25, 0.31, 1);
  return sp;
}

function buildAmmoMagMesh(mats) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.24), mats.tanCerakote);
  body.rotation.x = 0.16;
  g.add(body);
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.26), mats.polymer);
  base.position.set(0, -0.22, -0.035);
  base.rotation.x = 0.16;
  g.add(base);
  // Top brass cartridge peeking out
  const round = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.22, 10), mats.brass);
  round.rotation.x = Math.PI / 2;
  round.position.set(0, 0.23, 0.035);
  g.add(round);
  return g;
}

function buildShieldPlateMesh(mats) {
  const g = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.48, 0.07), mats.gunmetal);
  g.add(plate);
  const trimMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7 });
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.41, 0.06, 0.08), trimMat);
  strip.position.y = 0.1;
  g.add(strip);
  const strip2 = strip.clone();
  strip2.position.y = -0.1;
  g.add(strip2);
  return g;
}

function buildMedkitMesh() {
  const g = new THREE.Group();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.32, 0.16),
    new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.15, roughness: 0.45 })
  );
  g.add(box);
  const redMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.055, 0.175), redMat));
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.18, 0.175), redMat));
  return g;
}

function buildPickupGroup(typeKey) {
  const cfg = PICKUP_TYPES[typeKey];
  const mats = createWeaponMaterials();
  const root = new THREE.Group();
  const visual = new THREE.Group();

  let usingGLB = false;
  if (cfg.kind === 'weapon') {
    const glb = cloneWeaponForPickup(cfg.weaponId);
    if (glb) {
      visual.add(glb);
      usingGLB = true;
    } else {
      const built = buildWeaponModel(cfg.weaponId, mats);
      built.root.scale.setScalar(1.55);
      built.root.position.set(0, 0, 0.15);
      visual.add(built.root);
    }
  } else if (cfg.kind === 'ammo') {
    visual.add(buildAmmoMagMesh(mats));
  } else if (cfg.kind === 'shield') {
    visual.add(buildShieldPlateMesh(mats));
  } else {
    visual.add(buildMedkitMesh());
  }
  root.add(visual);

  // Subtle holographic glow ring beneath the floating item
  const ringMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(cfg.color),
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.40, 28), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.36;
  root.add(ring);

  const label = makeLabelSprite(cfg.label, cfg.color);
  label.position.set(0, 0.46, 0);
  root.add(label);

  // Subtle alpha-preserving additive glow sprite beneath floating pickup
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: new THREE.Color(cfg.color),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  }));
  glow.scale.set(1.15, 1.15, 1);
  glow.position.y = -0.18;
  glow.userData.isBloomHalo = true;
  root.add(glow);

  return { root, visual, ring, label, glow, usingGLB };
}

const POOL_KEYS = ['weapon_smg', 'ammo', 'weapon_sniper', 'shield', 'weapon_scar', 'medkit'];

export class PickupManager {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.items = new Map(); // id -> pickup obj
    this.nextId = 1;
    this.respawnTimers = [];
    this.hoverId = null;
    this.hoverProgress = 0; // 0..1
    this.bursts = [];
    this.burstGeo = new THREE.BoxGeometry(0.06, 0.06, 0.06);
    this.bloomEnabled = true;

    // Upgrade any already-spawned placeholder weapon pickups once real GLBs finish loading
    loadAllWeaponGLBs().then(() => this.upgradeToGLBs());
  }

  setBloomEnabled(enabled) {
    this.bloomEnabled = !!enabled;
    for (const item of this.items.values()) {
      if (item.mesh.glow) item.mesh.glow.visible = this.bloomEnabled;
    }
  }

  upgradeToGLBs() {
    for (const item of this.items.values()) {
      if (item.cfg.kind !== 'weapon' || item.mesh.usingGLB) continue;
      const glb = cloneWeaponForPickup(item.cfg.weaponId);
      if (!glb) continue;
      while (item.mesh.visual.children.length) item.mesh.visual.remove(item.mesh.visual.children[0]);
      item.mesh.visual.add(glb);
      item.mesh.usingGLB = true;
    }
  }

  clear() {
    for (const t of this.respawnTimers) clearTimeout(t);
    this.respawnTimers = [];
    for (const p of this.items.values()) this.root.remove(p.mesh.root);
    this.items.clear();
    this.hoverId = null;
    this.hoverProgress = 0;
  }

  // Spawn 4 initial world-anchored pickups around the player (2 visible in forward arc, 2 around sides/back)
  spawnInitialSet() {
    this.clear();
    const initial = [
      { key: 'weapon_smg', angleDeg: -22, dist: 4.8, y: -0.05 },
      { key: 'ammo', angleDeg: 20, dist: 4.6, y: -0.1 },
      { key: 'weapon_sniper', angleDeg: 118, dist: 5.5, y: 0.05 },
      { key: 'shield', angleDeg: -115, dist: 5.3, y: -0.05 }
    ];
    for (const s of initial) {
      this.spawnAt(s.key, (s.angleDeg * Math.PI) / 180, s.dist, s.y);
    }
  }

  spawnAt(typeKey, angleRad, dist = 5.0, y = 0.0) {
    const id = 'pk' + (this.nextId++);
    const cfg = PICKUP_TYPES[typeKey] || PICKUP_TYPES.ammo;
    const mesh = buildPickupGroup(typeKey);
    const x = Math.sin(angleRad) * dist;
    const z = -Math.cos(angleRad) * dist;
    mesh.root.position.set(x, y, z);
    this.root.add(mesh.root);

    const item = {
      id,
      typeKey,
      cfg,
      baseY: y,
      angle: angleRad,
      dist,
      phase: Math.random() * Math.PI * 2,
      mesh
    };
    this.items.set(id, item);
    return item;
  }

  _spawnPickupBurst(pos, hexColor) {
    const col = new THREE.Color(hexColor);
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: col });
      const m = new THREE.Mesh(this.burstGeo, mat);
      m.position.copy(pos);
      this.root.add(m);
      this.bursts.push({
        mesh: m,
        vel: new THREE.Vector3((Math.random() - 0.5) * 4.5, (Math.random() - 0.1) * 4.0, (Math.random() - 0.5) * 4.5),
        life: 0.42
      });
    }
  }

  collect(id) {
    const item = this.items.get(id);
    if (!item) return null;
    this._spawnPickupBurst(item.mesh.root.position, item.cfg.color);
    this.root.remove(item.mesh.root);
    this.items.delete(id);
    if (this.hoverId === id) {
      this.hoverId = null;
      this.hoverProgress = 0;
    }

    // Schedule respawn of a fresh pickup in 360° room space after 15s
    const timer = setTimeout(() => {
      const nextKey = POOL_KEYS[Math.floor(Math.random() * POOL_KEYS.length)];
      const angle = (Math.random() - 0.5) * Math.PI * 2;
      const dist = 4.2 + Math.random() * 2.2;
      const y = (Math.random() - 0.5) * 0.5;
      this.spawnAt(nextKey, angle, dist, y);
    }, PICKUP_RESPAWN_MS);
    this.respawnTimers.push(timer);

    return item;
  }

  // Update floating animation + Aim-to-Pick-Up raycast lock
  update(dt, now, camera, onCollect) {
    const origin = camera.position;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();

    let aimed = null;
    let bestDist = Infinity;

    for (const item of this.items.values()) {
      // Gentle bobbing & slow rotation
      const bob = Math.sin(now * 0.0028 + item.phase) * 0.09;
      item.mesh.root.position.y = item.baseY + bob;
      item.mesh.visual.rotation.y += dt * 1.15;
      item.mesh.ring.rotation.z -= dt * 1.4;

      // Check aim ray intersection (generous radius 0.65m so aiming on phone feels crisp)
      const toItem = item.mesh.root.position.clone().sub(origin);
      const proj = toItem.dot(dir);
      if (proj > 0.8 && proj < 12) {
        const closest = origin.clone().addScaledVector(dir, proj);
        const perp = closest.distanceTo(item.mesh.root.position);
        if (perp <= 0.68 && proj < bestDist) {
          aimed = item;
          bestDist = proj;
        }
      }
    }

    if (aimed) {
      if (this.hoverId !== aimed.id) {
        this.hoverId = aimed.id;
        this.hoverProgress = 0;
      }
      this.hoverProgress = Math.min(1, this.hoverProgress + dt / PICKUP_HOVER_SEC);
      if (this.hoverProgress >= 1) {
        const collected = this.collect(aimed.id);
        if (collected && onCollect) onCollect(collected);
      }
    } else {
      this.hoverId = null;
      this.hoverProgress = Math.max(0, this.hoverProgress - dt * 4);
    }

    // Update pickup burst particles
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        this.root.remove(b.mesh);
        b.mesh.material.dispose();
        this.bursts.splice(i, 1);
        continue;
      }
      b.mesh.position.addScaledVector(b.vel, dt);
      b.mesh.scale.setScalar(Math.max(0.05, b.life * 2.2));
    }

    return aimed ? { id: aimed.id, label: aimed.cfg.label, color: aimed.cfg.color, progress: this.hoverProgress } : null;
  }
}
