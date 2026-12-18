import * as THREE from 'three';
import { WeaponRig } from './weapons3d.js';
import { BASE_FOV } from './config.js';

function makeGridTexture(bg, line, accent) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = line;
  ctx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 64) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke();
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.strokeRect(4, 4, 248, 248);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildDemoCorridor() {
  const group = new THREE.Group();

  const floorTex = makeGridTexture('#181d25', '#252d3a', '#2e3847');
  floorTex.repeat.set(14, 14);
  const wallTex = makeGridTexture('#1f2530', '#2b3342', '#384357');
  wallTex.repeat.set(10, 3);

  const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.75, metalness: 0.25 });
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.8, metalness: 0.15 });
  const ceilMat = new THREE.MeshStandardMaterial({ color: 0x13171e, roughness: 0.9 });
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x2c3440, roughness: 0.65, metalness: 0.35 });
  const stripMat = new THREE.MeshBasicMaterial({ color: 0xbcd8ff });
  const orangeStrip = new THREE.MeshBasicMaterial({ color: 0xff8f2b });

  const R = 22;
  const H = 6.2;

  // Floor & ceiling
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.65;
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H - 1.65;
  group.add(ceil);

  // 4 outer arena walls
  const wallGeo = new THREE.PlaneGeometry(R * 2, H);
  const walls = [
    [0, H / 2 - 1.65, -R, 0],
    [0, H / 2 - 1.65, R, Math.PI],
    [-R, H / 2 - 1.65, 0, Math.PI / 2],
    [R, H / 2 - 1.65, 0, -Math.PI / 2]
  ];
  for (const [x, y, z, ry] of walls) {
    const w = new THREE.Mesh(wallGeo, wallMat);
    w.position.set(x, y, z);
    w.rotation.y = ry;
    group.add(w);
  }

  // Overhead tactical LED light strips + pillars around the room
  for (let i = -3; i <= 3; i++) {
    const strip = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.08, 0.25), stripMat);
    strip.position.set(0, H - 1.72, i * 6);
    group.add(strip);
  }

  const pillarPositions = [
    [-8, -10], [8, -10], [-8, 10], [8, 10],
    [-13, -3], [13, -3], [-13, 3], [13, 3]
  ];
  for (const [px, pz] of pillarPositions) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(1.1, H, 1.1), crateMat);
    p.position.set(px, H / 2 - 1.65, pz);
    group.add(p);
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.14, 1.14), orangeStrip);
    band.position.set(px, 0.2, pz);
    group.add(band);
  }

  // Tactical cover barriers & crates
  const barriers = [
    [-3.6, -1.0, -7.5, 2.2, 1.3, 0.9],
    [4.0, -1.0, -9.0, 2.4, 1.3, 0.9],
    [0.0, -1.1, -13.5, 3.4, 1.1, 1.1],
    [-7.0, -1.0, 1.5, 1.0, 1.3, 2.5],
    [7.2, -1.0, -1.0, 1.0, 1.3, 2.5],
    [2.5, -1.0, 9.5, 2.6, 1.3, 0.9]
  ];
  for (const [x, y, z, w, h, d] of barriers) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), crateMat);
    b.position.set(x, y, z);
    group.add(b);
  }

  return group;
}

function buildEnemyMesh(type) {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: type === 'bot' ? 0x2a313c : 0x222832,
    metalness: 0.72,
    roughness: 0.32
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: type === 'bot' ? 0xd84315 : 0xef5350,
    emissive: type === 'bot' ? 0x601400 : 0x801010,
    emissiveIntensity: 0.8,
    roughness: 0.3
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff2b2b });
  const rotorMat = new THREE.MeshBasicMaterial({ color: 0x90a4ae, transparent: true, opacity: 0.65, side: THREE.DoubleSide });

  const rotors = [];
  if (type === 'drone') {
    // Tactical quad-drone
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 1), bodyMat);
    core.scale.set(1.25, 0.65, 1.1);
    g.add(core);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 12), eyeMat);
    eye.position.set(0, -0.02, 0.36);
    g.add(eye);

    const armOffsets = [[-0.62, 0.14, -0.45], [0.62, 0.14, -0.45], [-0.62, 0.14, 0.45], [0.62, 0.14, 0.45]];
    for (const [ax, ay, az] of armOffsets) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.08, 0.1), bodyMat);
      arm.position.set(ax * 0.55, ay * 0.7, az * 0.55);
      arm.lookAt(ax, ay, az);
      g.add(arm);

      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.14, 8), accentMat);
      pod.position.set(ax, ay, az);
      g.add(pod);

      const blade = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.34, 12), rotorMat);
      blade.rotation.x = Math.PI / 2;
      blade.position.set(ax, ay + 0.09, az);
      g.add(blade);
      rotors.push(blade);
    }
  } else {
    // Armored Hover-Bot
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.85, 1.05, 0.55), bodyMat);
    g.add(torso);
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.38, 0.6), accentMat);
    chest.position.set(0, 0.1, 0);
    g.add(chest);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.32, 0.42), bodyMat);
    head.position.set(0, 0.72, 0);
    g.add(head);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.1, 0.44), eyeMat);
    visor.position.set(0, 0.74, 0.02);
    g.add(visor);
    // Shoulder pods
    const leftPod = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.55, 10), bodyMat);
    leftPod.rotation.x = Math.PI / 2;
    leftPod.position.set(-0.6, 0.25, 0.1);
    g.add(leftPod);
    const rightPod = leftPod.clone();
    rightPod.position.x = 0.6;
    g.add(rightPod);
  }

  // Telegraph attack laser beam (hidden until locking on)
  const laserGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1)
  ]);
  const laserMat = new THREE.LineBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.85 });
  const laser = new THREE.Line(laserGeo, laserMat);
  laser.visible = false;

  // Floating HP bar above enemy
  const hpBg = new THREE.Mesh(
    new THREE.PlaneGeometry(0.9, 0.09),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6, side: THREE.DoubleSide })
  );
  hpBg.position.set(0, type === 'bot' ? 1.15 : 0.62, 0);
  g.add(hpBg);

  const hpFill = new THREE.Mesh(
    new THREE.PlaneGeometry(0.86, 0.06),
    new THREE.MeshBasicMaterial({ color: 0xff4444, side: THREE.DoubleSide })
  );
  hpFill.position.set(0, type === 'bot' ? 1.15 : 0.62, 0.01);
  g.add(hpFill);

  return { group: g, rotors, laser, hpFill, bodyMat };
}

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.05, 80);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    // Tactical lighting
    const hemi = new THREE.HemisphereLight(0xdce8ff, 0x2a303a, 1.35);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(4, 9, 5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x88b4ff, 0.55);
    rim.position.set(-5, 3, -6);
    this.scene.add(rim);

    // Demo indoor corridor fallback (visible only when camera is off/unavailable)
    this.demoRoom = buildDemoCorridor();
    this.demoRoom.visible = false;
    this.scene.add(this.demoRoom);

    // First-person 3D weapon rig
    this.weapons = new WeaponRig(this.camera);

    // Co-op virtual enemies & explosion particles
    this.enemyRoot = new THREE.Group();
    this.scene.add(this.enemyRoot);
    this.enemies = new Map(); // id -> enemy obj
    this.particles = [];
    this.partGeo = new THREE.BoxGeometry(0.11, 0.11, 0.11);

    this.targetFov = BASE_FOV;
    this.demoVisible = false;

    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setDemoMode(enabled) {
    this.demoVisible = enabled;
    this.demoRoom.visible = enabled;
    if (enabled) {
      this.scene.fog = new THREE.FogExp2(0x11161f, 0.028);
      this.renderer.setClearColor(0x11161f, 1);
    } else {
      this.scene.fog = null;
      this.renderer.setClearColor(0x000000, 0);
    }
  }

  setCameraOrientation(yaw, pitch) {
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
  }

  setTargetFov(fov) {
    this.targetFov = fov;
  }

  // --- Enemy management ---
  clearEnemies() {
    for (const e of this.enemies.values()) {
      this.enemyRoot.remove(e.mesh.group);
      this.enemyRoot.remove(e.mesh.laser);
    }
    this.enemies.clear();
  }

  upsertEnemy(data) {
    let e = this.enemies.get(data.id);
    if (!e) {
      const mesh = buildEnemyMesh(data.type || 'drone');
      this.enemyRoot.add(mesh.group);
      this.enemyRoot.add(mesh.laser);
      e = {
        id: data.id,
        type: data.type || 'drone',
        hp: data.hp,
        maxHp: data.maxHp || data.hp,
        pos: new THREE.Vector3(data.x, data.y, data.z),
        targetPos: new THREE.Vector3(data.x, data.y, data.z),
        charging: !!data.charging,
        hitFlash: 0,
        mesh
      };
      mesh.group.position.copy(e.pos);
      this.enemies.set(data.id, e);
    } else {
      e.hp = data.hp;
      e.maxHp = data.maxHp || e.maxHp;
      e.targetPos.set(data.x, data.y, data.z);
      e.charging = !!data.charging;
    }
    return e;
  }

  removeEnemy(id, explode = false) {
    const e = this.enemies.get(id);
    if (!e) return;
    if (explode) this.spawnExplosion(e.mesh.group.position);
    this.enemyRoot.remove(e.mesh.group);
    this.enemyRoot.remove(e.mesh.laser);
    this.enemies.delete(id);
  }

  flashEnemyHit(id) {
    const e = this.enemies.get(id);
    if (e) e.hitFlash = 0.14;
  }

  spawnExplosion(pos) {
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xff9800 : 0xffeb3b });
      const m = new THREE.Mesh(this.partGeo, mat);
      m.position.copy(pos);
      this.enemyRoot.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3((Math.random() - 0.5) * 9, (Math.random() - 0.2) * 8, (Math.random() - 0.5) * 9),
        life: 0.45 + Math.random() * 0.35
      });
    }
  }

  // Check if crosshair ray hits any virtual Co-op enemy
  raycastEnemy() {
    const origin = this.camera.position.clone();
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    let best = null;
    let bestDist = Infinity;

    for (const e of this.enemies.values()) {
      const toEnemy = e.mesh.group.position.clone().sub(origin);
      const proj = toEnemy.dot(dir);
      if (proj <= 0.5) continue;
      const closest = origin.clone().addScaledVector(dir, proj);
      const perpDist = closest.distanceTo(e.mesh.group.position);
      const hitRadius = e.type === 'bot' ? 1.05 : 0.95;
      if (perpDist <= hitRadius && proj < bestDist) {
        best = e;
        bestDist = proj;
      }
    }
    return best;
  }

  update(dt, now) {
    // Smooth FOV zoom
    if (Math.abs(this.camera.fov - this.targetFov) > 0.05) {
      this.camera.fov += (this.targetFov - this.camera.fov) * Math.min(1, dt * 12);
      this.camera.updateProjectionMatrix();
    }

    this.weapons.update(dt);

    // Animate virtual enemies
    for (const e of this.enemies.values()) {
      e.pos.lerp(e.targetPos, Math.min(1, dt * 8));
      const bob = Math.sin(now * 0.003 + e.pos.x) * 0.16;
      e.mesh.group.position.set(e.pos.x, e.pos.y + bob, e.pos.z);
      e.mesh.group.lookAt(this.camera.position.x, e.pos.y + bob, this.camera.position.z);

      for (const r of e.mesh.rotors) r.rotation.z += dt * 28;

      // HP bar scaling
      const frac = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHp)));
      e.mesh.hpFill.scale.x = frac;
      e.mesh.hpFill.position.x = -(1 - frac) * 0.43;

      // Hit flash
      if (e.hitFlash > 0) {
        e.hitFlash -= dt;
        e.mesh.bodyMat.emissive.setHex(e.hitFlash > 0 ? 0xffffff : 0x000000);
        e.mesh.bodyMat.emissiveIntensity = e.hitFlash > 0 ? 0.65 : 0;
      }

      // Telegraph red laser when charging
      if (e.charging) {
        e.mesh.laser.visible = true;
        const pts = e.mesh.laser.geometry.attributes.position;
        pts.setXYZ(0, e.mesh.group.position.x, e.mesh.group.position.y, e.mesh.group.position.z);
        pts.setXYZ(1, this.camera.position.x, this.camera.position.y - 0.25, this.camera.position.z);
        pts.needsUpdate = true;
      } else {
        e.mesh.laser.visible = false;
      }
    }

    // Update explosion particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.enemyRoot.remove(p.mesh);
        p.mesh.material.dispose();
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= 9.5 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += dt * 8;
      p.mesh.rotation.y += dt * 6;
      p.mesh.scale.setScalar(Math.max(0.05, p.life * 1.4));
    }

    this.renderer.render(this.scene, this.camera);
  }
}
