import * as THREE from 'three';

function makeMaterials() {
  return {
    receiver: new THREE.MeshStandardMaterial({ color: 0x454e5c, metalness: 0.62, roughness: 0.36 }),
    polymer: new THREE.MeshStandardMaterial({ color: 0x2d333d, metalness: 0.22, roughness: 0.62 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x677282, metalness: 0.82, roughness: 0.25 }),
    darkRail: new THREE.MeshStandardMaterial({ color: 0x242a33, metalness: 0.52, roughness: 0.44 }),
    tanAccent: new THREE.MeshStandardMaterial({ color: 0x3f3a32, metalness: 0.2, roughness: 0.68 }),
    lens: new THREE.MeshStandardMaterial({ color: 0x112233, metalness: 0.9, roughness: 0.08, transparent: true, opacity: 0.55 }),
    redDot: new THREE.MeshBasicMaterial({ color: 0xff2a2a }),
    tritium: new THREE.MeshBasicMaterial({ color: 0x55ff88 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xdca93c, metalness: 0.88, roughness: 0.22 })
  };
}

function makeMuzzleFlashTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const cx = 128, cy = 128;

  // Star spikes
  ctx.save();
  ctx.translate(cx, cy);
  const spikes = 8;
  for (let i = 0; i < spikes; i++) {
    ctx.rotate((Math.PI * 2) / spikes);
    const len = i % 2 === 0 ? 118 : 74;
    const w = i % 2 === 0 ? 22 : 14;
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,255,235,1)');
    grad.addColorStop(0.3, 'rgba(255,210,70,0.95)');
    grad.addColorStop(0.7, 'rgba(255,115,20,0.55)');
    grad.addColorStop(1, 'rgba(255,70,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -w * 0.5);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, w * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Bright core
  const rad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 62);
  rad.addColorStop(0, 'rgba(255,255,255,1)');
  rad.addColorStop(0.35, 'rgba(255,235,130,0.95)');
  rad.addColorStop(0.7, 'rgba(255,130,25,0.45)');
  rad.addColorStop(1, 'rgba(255,80,0,0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function buildMuzzleFlashGroup(tex) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  // Front star plane
  const p1 = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.44), mat);
  g.add(p1);
  // Crossed axial flame planes pointing forward (-Z)
  const p2 = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.24), mat);
  p2.rotation.y = Math.PI / 2;
  p2.position.z = -0.14;
  g.add(p2);

  const p3 = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.24), mat);
  p3.rotation.y = Math.PI / 2;
  p3.rotation.x = Math.PI / 2;
  p3.position.z = -0.14;
  g.add(p3);

  g.visible = false;
  return g;
}

function addBox(parent, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function addCyl(parent, rt, rb, len, seg, mat, x = 0, y = 0, z = 0, rx = Math.PI / 2, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function buildM4(mats) {
  const root = new THREE.Group();

  // Upper & lower receiver
  addBox(root, 0.056, 0.072, 0.27, mats.receiver, 0, 0.015, 0.0);
  addBox(root, 0.05, 0.052, 0.22, mats.polymer, 0, -0.032, 0.02);

  // Ejection port recess on right side (+X)
  addBox(root, 0.008, 0.022, 0.068, mats.steel, 0.028, 0.022, -0.02);

  // Picatinny top rail along receiver + handguard
  addBox(root, 0.03, 0.012, 0.52, mats.darkRail, 0, 0.056, -0.13);
  for (let i = 0; i < 16; i++) {
    addBox(root, 0.033, 0.006, 0.014, mats.steel, 0, 0.062, 0.09 - i * 0.031);
  }

  // Quad-rail tactical handguard
  addBox(root, 0.062, 0.064, 0.27, mats.darkRail, 0, 0.016, -0.27);
  // Side rail strips
  addBox(root, 0.072, 0.018, 0.24, mats.steel, 0, 0.016, -0.27);
  // Angled foregrip
  addBox(root, 0.036, 0.058, 0.042, mats.polymer, 0, -0.042, -0.29, 0.22, 0, 0);

  // Barrel & gas block & birdcage flash hider
  addCyl(root, 0.013, 0.014, 0.26, 12, mats.steel, 0, 0.018, -0.50);
  addBox(root, 0.028, 0.046, 0.03, mats.darkRail, 0, 0.028, -0.43);
  addCyl(root, 0.018, 0.017, 0.055, 10, mats.darkRail, 0, 0.018, -0.64);

  // Tactical buttstock & buffer tube
  addCyl(root, 0.019, 0.019, 0.18, 10, mats.receiver, 0, 0.016, 0.21);
  addBox(root, 0.046, 0.115, 0.15, mats.polymer, 0, -0.018, 0.28);
  addBox(root, 0.05, 0.12, 0.018, mats.darkRail, 0, -0.02, 0.358);

  // Pistol grip
  addBox(root, 0.038, 0.105, 0.048, mats.polymer, 0, -0.088, 0.095, -0.28, 0, 0);
  // Trigger guard
  addBox(root, 0.022, 0.008, 0.055, mats.darkRail, 0, -0.072, 0.035);

  // Red-dot holographic sight (EOTech / Aimpoint hybrid)
  const optic = new THREE.Group();
  optic.position.set(0, 0.095, -0.02);
  addBox(optic, 0.046, 0.014, 0.095, mats.darkRail, 0, -0.022, 0);
  addBox(optic, 0.008, 0.046, 0.088, mats.receiver, -0.021, 0.006, 0);
  addBox(optic, 0.008, 0.046, 0.088, mats.receiver, 0.021, 0.006, 0);
  addBox(optic, 0.05, 0.008, 0.088, mats.receiver, 0, 0.032, 0);
  addBox(optic, 0.034, 0.036, 0.004, mats.lens, 0, 0.006, -0.015);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0032, 8, 8), mats.redDot);
  dot.position.set(0, 0.006, -0.012);
  optic.add(dot);
  root.add(optic);

  // Removable curved magazine (for reload animation)
  const mag = new THREE.Group();
  mag.position.set(0, -0.095, -0.058);
  addBox(mag, 0.034, 0.135, 0.062, mats.polymer, 0, 0, 0, 0.14, 0, 0);
  addBox(mag, 0.038, 0.014, 0.066, mats.darkRail, 0, -0.068, -0.01, 0.14, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide: null,
    muzzlePos: new THREE.Vector3(0, 0.018, -0.69),
    ejectPos: new THREE.Vector3(0.042, 0.026, -0.02),
    hipPos: new THREE.Vector3(0.19, -0.155, -0.43),
    hipRot: new THREE.Euler(0.02, -0.07, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.102, -0.34),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

function buildPistol(mats) {
  const root = new THREE.Group();

  // Polymer frame & grip
  addBox(root, 0.038, 0.034, 0.20, mats.polymer, 0, -0.008, -0.02);
  addBox(root, 0.036, 0.11, 0.052, mats.polymer, 0, -0.068, 0.058, -0.24, 0, 0);
  addBox(root, 0.022, 0.007, 0.052, mats.polymer, 0, -0.046, 0.002);

  // Moving metal slide
  const slide = new THREE.Group();
  addBox(slide, 0.040, 0.036, 0.215, mats.receiver, 0, 0.024, -0.025);
  // Rear serrations
  for (let i = 0; i < 5; i++) {
    addBox(slide, 0.043, 0.024, 0.005, mats.darkRail, 0, 0.024, 0.035 + i * 0.01);
  }
  // Ejection port cutout
  addBox(slide, 0.01, 0.016, 0.046, mats.steel, 0.018, 0.03, -0.022);
  // Tritium 3-dot iron sights
  addBox(slide, 0.008, 0.01, 0.008, mats.darkRail, -0.011, 0.046, 0.075);
  addBox(slide, 0.008, 0.01, 0.008, mats.darkRail, 0.011, 0.046, 0.075);
  addBox(slide, 0.004, 0.004, 0.004, mats.tritium, -0.011, 0.047, 0.079);
  addBox(slide, 0.004, 0.004, 0.004, mats.tritium, 0.011, 0.047, 0.079);
  addBox(slide, 0.007, 0.011, 0.01, mats.darkRail, 0, 0.046, -0.122);
  addBox(slide, 0.004, 0.004, 0.004, mats.tritium, 0, 0.048, -0.118);
  root.add(slide);

  // Barrel tip
  addCyl(root, 0.01, 0.01, 0.03, 10, mats.steel, 0, 0.024, -0.142);

  // Magazine inside grip
  const mag = new THREE.Group();
  mag.position.set(0, -0.09, 0.068);
  addBox(mag, 0.028, 0.095, 0.042, mats.darkRail, 0, 0, 0, -0.24, 0, 0);
  addBox(mag, 0.036, 0.012, 0.052, mats.polymer, 0, -0.048, 0.012, -0.24, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide,
    muzzlePos: new THREE.Vector3(0, 0.024, -0.175),
    ejectPos: new THREE.Vector3(0.032, 0.036, -0.022),
    hipPos: new THREE.Vector3(0.18, -0.15, -0.38),
    hipRot: new THREE.Euler(0.03, -0.08, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.052, -0.31),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

function buildSniper(mats) {
  const root = new THREE.Group();

  // Chassis & stock (dark tactical polymer + matte receiver)
  addBox(root, 0.056, 0.068, 0.44, mats.tanAccent, 0, -0.01, -0.04);
  addBox(root, 0.05, 0.095, 0.24, mats.tanAccent, 0, -0.022, 0.25);
  addBox(root, 0.046, 0.03, 0.11, mats.polymer, 0, 0.032, 0.23); // cheek rest
  addBox(root, 0.038, 0.09, 0.045, mats.polymer, 0, -0.072, 0.12, -0.32, 0, 0);

  // Steel receiver & bolt handle
  addCyl(root, 0.024, 0.024, 0.24, 12, mats.receiver, 0, 0.028, -0.02);
  addCyl(root, 0.006, 0.006, 0.06, 8, mats.steel, 0.038, 0.02, 0.03, 0, 0, Math.PI / 2.2);
  const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 10), mats.darkRail);
  boltKnob.position.set(0.066, 0.012, 0.03);
  root.add(boltKnob);

  // Long heavy fluted barrel + muzzle brake
  addCyl(root, 0.014, 0.018, 0.56, 12, mats.steel, 0, 0.028, -0.42);
  addBox(root, 0.034, 0.028, 0.065, mats.darkRail, 0, 0.028, -0.71);

  // Folded bipod legs under forend
  addCyl(root, 0.008, 0.008, 0.18, 8, mats.darkRail, -0.032, -0.046, -0.36);
  addCyl(root, 0.008, 0.008, 0.18, 8, mats.darkRail, 0.032, -0.046, -0.36);

  // High-power tactical scope
  addBox(root, 0.028, 0.028, 0.03, mats.darkRail, 0, 0.062, 0.03);
  addBox(root, 0.028, 0.028, 0.03, mats.darkRail, 0, 0.062, -0.10);
  addCyl(root, 0.021, 0.021, 0.30, 14, mats.receiver, 0, 0.088, -0.04);
  addCyl(root, 0.031, 0.023, 0.095, 14, mats.darkRail, 0, 0.088, -0.22); // objective bell
  addCyl(root, 0.026, 0.022, 0.065, 14, mats.darkRail, 0, 0.088, 0.12);  // eyepiece
  addCyl(root, 0.011, 0.011, 0.026, 10, mats.steel, 0, 0.112, -0.04, 0, 0, 0); // turret

  // Box magazine
  const mag = new THREE.Group();
  mag.position.set(0, -0.068, -0.055);
  addBox(mag, 0.034, 0.072, 0.082, mats.darkRail, 0, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide: null,
    muzzlePos: new THREE.Vector3(0, 0.028, -0.76),
    ejectPos: new THREE.Vector3(0.04, 0.032, 0.01),
    hipPos: new THREE.Vector3(0.20, -0.16, -0.44),
    hipRot: new THREE.Euler(0.02, -0.06, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.088, -0.25),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

export class WeaponRig {
  constructor(camera) {
    this.camera = camera;
    this.mats = makeMaterials();
    this.rig = new THREE.Group();
    this.camera.add(this.rig);

    this.models = {
      m4: buildM4(this.mats),
      pistol: buildPistol(this.mats),
      sniper: buildSniper(this.mats)
    };

    for (const key of Object.keys(this.models)) {
      this.models[key].root.visible = false;
      this.rig.add(this.models[key].root);
    }

    this.flashTex = makeMuzzleFlashTexture();
    this.muzzleFlash = buildMuzzleFlashGroup(this.flashTex);
    this.rig.add(this.muzzleFlash);

    this.flashLight = new THREE.PointLight(0xffb84d, 0, 3.0, 1.5);
    this.rig.add(this.flashLight);
    const wpnKey = new THREE.PointLight(0xe6f0ff, 1.6, 3.0);
    wpnKey.position.set(0.45, 0.45, 0.35);
    this.camera.add(wpnKey);

    // 3D brass shell casing pool (attached to camera space so shells tumble realistically out of frame)
    this.shellGroup = new THREE.Group();
    this.camera.add(this.shellGroup);
    this.shells = [];
    this.shellGeo = new THREE.CylinderGeometry(0.0055, 0.006, 0.026, 8);
    this.shellGeo.rotateZ(Math.PI / 2);

    this.activeId = 'm4';
    this.setWeapon('m4');

    // Animation state
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.flashTimer = 0;
    this.slideKick = 0;
    this.adsAmount = 0;
    this.adsTarget = false;
    this.reloadProgress = -1; // -1 = not reloading, 0..1 = reloading
    this.reloadDuration = 1.8;
    this.swayX = 0;
    this.swayY = 0;
    this.time = 0;
    this.hiddenForScope = false;
  }

  setWeapon(id) {
    if (!this.models[id]) return;
    for (const k of Object.keys(this.models)) {
      this.models[k].root.visible = k === id;
      if (this.models[k].mag) this.models[k].mag.position.y = k === 'm4' ? -0.095 : k === 'pistol' ? -0.09 : -0.068;
    }
    this.activeId = id;
    const m = this.models[id];
    this.muzzleFlash.position.copy(m.muzzlePos);
    this.flashLight.position.copy(m.muzzlePos).add(new THREE.Vector3(0, 0.04, 0.08));
    this.recoilZ = 0.04; // quick equip pop
    this.recoilPitch = -0.08;
  }

  setADS(active, hideModelForScope = false) {
    this.adsTarget = active;
    this.hiddenForScope = active && hideModelForScope;
  }

  setSway(dx, dy) {
    this.swayX = THREE.MathUtils.clamp(dx, -0.035, 0.035);
    this.swayY = THREE.MathUtils.clamp(dy, -0.035, 0.035);
  }

  triggerShot(weaponCfg) {
    this.recoilZ = Math.min(0.18, this.recoilZ + weaponCfg.recoilKick);
    this.recoilPitch = Math.min(0.28, this.recoilPitch + weaponCfg.recoilPitch);
    this.recoilRoll = (Math.random() - 0.5) * 0.06;
    this.slideKick = 0.045;

    // Bright star muzzle flash
    this.flashTimer = 0.095;
    this.muzzleFlash.visible = !this.hiddenForScope;
    const s = weaponCfg.id === 'sniper' ? 1.35 : weaponCfg.id === 'pistol' ? 0.72 : 1.0;
    this.muzzleFlash.scale.set(s * (0.9 + Math.random() * 0.25), s * (0.9 + Math.random() * 0.25), s);
    this.muzzleFlash.rotation.z = Math.random() * Math.PI * 2;
    this.flashLight.intensity = weaponCfg.id === 'sniper' ? 6.5 : 4.5;

    // Eject 3D brass shell casing from right ejection port
    if (!this.hiddenForScope) {
      this._spawnShell(weaponCfg.id);
    }
  }

  _spawnShell(weaponId) {
    const m = this.models[this.activeId];
    const mesh = new THREE.Mesh(this.shellGeo, this.mats.brass);
    const scale = weaponId === 'sniper' ? 1.35 : weaponId === 'pistol' ? 0.85 : 1.05;
    mesh.scale.setScalar(scale);

    // Transform ejection port from rig space into camera space
    const startPos = m.ejectPos.clone();
    this.rig.localToWorld(startPos);
    this.camera.worldToLocal(startPos);
    mesh.position.copy(startPos);
    mesh.rotation.set(Math.random(), Math.random(), Math.random());

    this.shellGroup.add(mesh);
    this.shells.push({
      mesh,
      vel: new THREE.Vector3(
        0.55 + Math.random() * 0.35,   // right (+X)
        0.38 + Math.random() * 0.28,   // up (+Y)
        0.10 + Math.random() * 0.18    // slightly back (+Z)
      ),
      rotVel: new THREE.Vector3(
        (Math.random() - 0.5) * 26,
        14 + Math.random() * 14,
        (Math.random() - 0.5) * 26
      ),
      life: 0.75
    });

    // Cap pool size for mobile performance
    if (this.shells.length > 24) {
      const old = this.shells.shift();
      this.shellGroup.remove(old.mesh);
    }
  }

  startReload(duration) {
    this.reloadProgress = 0;
    this.reloadDuration = duration;
  }

  cancelReload() {
    this.reloadProgress = -1;
    const m = this.models[this.activeId];
    if (m && m.mag) {
      m.mag.position.y = this.activeId === 'm4' ? -0.095 : this.activeId === 'pistol' ? -0.09 : -0.068;
    }
  }

  getActiveShellCount() {
    return this.shells.length;
  }

  update(dt) {
    this.time += dt;
    const m = this.models[this.activeId];
    if (!m) return;

    // Visibility when sniper scope is active
    this.rig.visible = !this.hiddenForScope;

    // Smooth ADS lerp
    const adsGoal = this.adsTarget && this.reloadProgress < 0 ? 1 : 0;
    this.adsAmount += (adsGoal - this.adsAmount) * Math.min(1, dt * 12);

    // Recoil spring recovery
    const decay = Math.exp(-dt * 16);
    this.recoilZ *= decay;
    this.recoilPitch *= decay;
    this.recoilRoll *= decay;
    this.slideKick *= Math.exp(-dt * 24);
    if (m.slide) m.slide.position.z = this.slideKick;

    // Muzzle flash timer
    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) {
        this.muzzleFlash.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    // Idle breathing + gyro sway
    const breathAmp = 1 - this.adsAmount * 0.75;
    const bx = Math.sin(this.time * 1.9) * 0.0045 * breathAmp;
    const by = Math.cos(this.time * 3.8) * 0.0032 * breathAmp;

    // Reload animation (tilt weapon + drop/insert mag)
    let relX = 0, relY = 0, relRoll = 0, relPitch = 0;
    const baseMagY = this.activeId === 'm4' ? -0.095 : this.activeId === 'pistol' ? -0.09 : -0.068;
    if (this.reloadProgress >= 0) {
      this.reloadProgress += dt / this.reloadDuration;
      const p = Math.min(1, this.reloadProgress);
      const tiltEnv = Math.sin(p * Math.PI);
      relRoll = 0.52 * tiltEnv;
      relPitch = -0.22 * tiltEnv;
      relY = -0.06 * tiltEnv;
      relX = -0.04 * tiltEnv;

      if (m.mag) {
        if (p < 0.35) {
          m.mag.position.y = baseMagY - (p / 0.35) * 0.22;
        } else if (p < 0.65) {
          m.mag.position.y = baseMagY - 0.22;
        } else {
          const back = (p - 0.65) / 0.35;
          m.mag.position.y = baseMagY - (1 - back) * 0.22;
        }
      }
      if (this.reloadProgress >= 1) {
        this.reloadProgress = -1;
        if (m.mag) m.mag.position.y = baseMagY;
      }
    }

    // Final rig transform
    const pos = m.hipPos.clone().lerp(m.adsPos, this.adsAmount);
    pos.x += bx + this.swayX * breathAmp + relX;
    pos.y += by + this.swayY * breathAmp + relY;
    pos.z += this.recoilZ;

    const rx = THREE.MathUtils.lerp(m.hipRot.x, m.adsRot.x, this.adsAmount) + this.recoilPitch + relPitch;
    const ry = THREE.MathUtils.lerp(m.hipRot.y, m.adsRot.y, this.adsAmount);
    const rz = THREE.MathUtils.lerp(m.hipRot.z, m.adsRot.z, this.adsAmount) + this.recoilRoll + relRoll;

    this.rig.position.copy(pos);
    this.rig.rotation.set(rx, ry, rz);

    // Update tumbling brass shell casings
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.shellGroup.remove(s.mesh);
        this.shells.splice(i, 1);
        continue;
      }
      s.vel.y -= 3.8 * dt; // gravity
      s.mesh.position.addScaledVector(s.vel, dt);
      s.mesh.rotation.x += s.rotVel.x * dt;
      s.mesh.rotation.y += s.rotVel.y * dt;
      s.mesh.rotation.z += s.rotVel.z * dt;
    }
  }
}
