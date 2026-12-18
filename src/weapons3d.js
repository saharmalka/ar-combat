import * as THREE from 'three';
import { createWeaponMaterials } from './pbrTextures.js';
import { loadAllWeaponGLBs, cloneWeaponForRig, getGlowTexture } from './modelLoader.js';

function makeMuzzleFlashTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  const cx = 128, cy = 128;

  ctx.save();
  ctx.translate(cx, cy);
  const spikes = 8;
  for (let i = 0; i < spikes; i++) {
    ctx.rotate((Math.PI * 2) / spikes);
    const len = i % 2 === 0 ? 122 : 78;
    const w = i % 2 === 0 ? 24 : 15;
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,255,240,1)');
    grad.addColorStop(0.28, 'rgba(255,215,80,0.96)');
    grad.addColorStop(0.68, 'rgba(255,115,20,0.58)');
    grad.addColorStop(1, 'rgba(255,65,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -w * 0.5);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, w * 0.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  const rad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 66);
  rad.addColorStop(0, 'rgba(255,255,255,1)');
  rad.addColorStop(0.35, 'rgba(255,235,140,0.95)');
  rad.addColorStop(0.7, 'rgba(255,130,25,0.45)');
  rad.addColorStop(1, 'rgba(255,80,0,0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeHoloReticleTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const cx = 64, cy = 64;
  ctx.strokeStyle = '#ff2b2b';
  ctx.shadowColor = '#ff2b2b';
  ctx.shadowBlur = 8;
  ctx.lineWidth = 3;
  // Outer EOTech ring
  ctx.beginPath();
  ctx.arc(cx, cy, 28, 0, Math.PI * 2);
  ctx.stroke();
  // 4 cardinal ticks
  const ticks = [[64, 24, 64, 36], [64, 92, 64, 104], [24, 64, 36, 64], [92, 64, 104, 64]];
  for (const [x1, y1, x2, y2] of ticks) {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  // Center red dot
  ctx.fillStyle = '#ff4444';
  ctx.beginPath();
  ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

let _holoReticleMat = null;
function getHoloReticleMat() {
  if (!_holoReticleMat) {
    _holoReticleMat = new THREE.MeshBasicMaterial({
      map: makeHoloReticleTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide
    });
  }
  return _holoReticleMat;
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

  const p1 = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.46), mat);
  g.add(p1);
  const p2 = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.26), mat);
  p2.rotation.y = Math.PI / 2;
  p2.position.z = -0.15;
  g.add(p2);
  const p3 = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.26), mat);
  p3.rotation.y = Math.PI / 2;
  p3.rotation.x = Math.PI / 2;
  p3.position.z = -0.15;
  g.add(p3);

  // Soft volumetric additive bloom halo (alpha-preserving over live camera!)
  const haloMat = new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: 0xffaa33,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const halo = new THREE.Sprite(haloMat);
  halo.scale.set(0.38, 0.38, 1);
  halo.userData.isBloomHalo = true;
  g.add(halo);
  g.userData.bloomHalo = halo;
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

// 1. SCAR-L Tactical (Desert-Tan Cerakote + Dark Polymer + 3D EOTech Holographic Sight)
function buildSCAR(mats) {
  const root = new THREE.Group();

  // Monolithic Desert-Tan upper receiver & ventilated handguard
  addBox(root, 0.062, 0.072, 0.48, mats.tanCerakote, 0, 0.02, -0.12);
  // Lower receiver (darker tan/polymer)
  addBox(root, 0.052, 0.048, 0.24, mats.tanDark, 0, -0.032, 0.02);
  // Cheek & upper bevel strip
  addBox(root, 0.048, 0.016, 0.46, mats.tanDark, 0, 0.056, -0.12);

  // Ejection port & reciprocating charging handle
  addBox(root, 0.008, 0.022, 0.072, mats.steel, 0.031, 0.025, -0.04);
  addCyl(root, 0.007, 0.007, 0.036, 8, mats.darkRail, -0.042, 0.032, -0.14, 0, 0, Math.PI / 2);

  // Full-length top Picatinny rail + machined teeth
  addBox(root, 0.032, 0.011, 0.50, mats.darkRail, 0, 0.064, -0.12);
  for (let i = 0; i < 18; i++) {
    addBox(root, 0.035, 0.006, 0.012, mats.gunmetal, 0, 0.07, 0.11 - i * 0.027);
  }
  // Side tactical rails
  addBox(root, 0.074, 0.018, 0.22, mats.darkRail, 0, 0.02, -0.26);

  // Vertical tactical foregrip
  addCyl(root, 0.015, 0.014, 0.095, 10, mats.polymer, 0, -0.062, -0.28, 0, 0, 0);
  addBox(root, 0.034, 0.016, 0.044, mats.darkRail, 0, -0.018, -0.28);

  // Heavy steel barrel + tactical suppressor / flash-hider
  addCyl(root, 0.013, 0.015, 0.20, 12, mats.steel, 0, 0.022, -0.44);
  addCyl(root, 0.022, 0.022, 0.15, 14, mats.gunmetal, 0, 0.022, -0.59);
  addCyl(root, 0.016, 0.016, 0.012, 12, mats.darkRail, 0, 0.022, -0.668);

  // SCAR Ugg-boot folding buttstock
  addBox(root, 0.048, 0.098, 0.24, mats.tanCerakote, 0, -0.008, 0.24);
  addBox(root, 0.046, 0.03, 0.13, mats.tanDark, 0, 0.044, 0.22); // adjustable cheek riser
  addBox(root, 0.05, 0.105, 0.018, mats.polymer, 0, -0.01, 0.362);

  // Stippled pistol grip + trigger guard
  addBox(root, 0.038, 0.105, 0.048, mats.polymer, 0, -0.088, 0.092, -0.28, 0, 0);
  addBox(root, 0.022, 0.008, 0.055, mats.darkRail, 0, -0.072, 0.034);

  // 3D EOTech-style Holographic Sight (center at Y = 0.112)
  const optic = new THREE.Group();
  optic.position.set(0, 0.112, -0.01);
  // Base clamp + battery compartment
  addBox(optic, 0.052, 0.024, 0.115, mats.gunmetal, 0, -0.034, -0.015);
  addBox(optic, 0.046, 0.018, 0.048, mats.tanDark, 0, -0.016, -0.055);
  // Protective hood frame (wide open window for clean ADS look-through!)
  addBox(optic, 0.009, 0.058, 0.082, mats.darkRail, -0.029, 0.004, 0.0);
  addBox(optic, 0.009, 0.058, 0.082, mats.darkRail, 0.029, 0.004, 0.0);
  addBox(optic, 0.068, 0.009, 0.082, mats.darkRail, 0, 0.035, 0.0);
  // Side brightness adjustment dial
  addCyl(optic, 0.009, 0.009, 0.012, 10, mats.steel, 0.037, -0.026, -0.01, 0, 0, Math.PI / 2);
  // Translucent tinted glass lens
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.05), mats.holoGlass);
  glass.position.set(0, 0.004, -0.012);
  optic.add(glass);
  // Glowing red holographic reticle plane inside the glass
  const ret = new THREE.Mesh(new THREE.PlaneGeometry(0.036, 0.036), getHoloReticleMat());
  ret.position.set(0, 0.004, -0.010);
  optic.add(ret);
  root.add(optic);

  // Removable curved tan magazine
  const mag = new THREE.Group();
  mag.position.set(0, -0.098, -0.062);
  addBox(mag, 0.034, 0.14, 0.062, mats.tanCerakote, 0, 0, 0, 0.14, 0, 0);
  addBox(mag, 0.038, 0.014, 0.066, mats.polymer, 0, -0.07, -0.01, 0.14, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide: null,
    baseMagY: -0.098,
    muzzlePos: new THREE.Vector3(0, 0.022, -0.71),
    ejectPos: new THREE.Vector3(0.044, 0.028, -0.04),
    hipPos: new THREE.Vector3(0.19, -0.155, -0.42),
    hipRot: new THREE.Euler(0.02, -0.06, 0.0),
    // Aligned so camera optical axis (0,0) looks right through optic center (0, 0.116)
    adsPos: new THREE.Vector3(0.0, -0.116, -0.25),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

// 2. MP7 / Vector Tactical SMG (Compact Two-Tone Tan/Charcoal + Reflex Optic + Extended Mag)
function buildSMG(mats) {
  const root = new THREE.Group();

  // Compact boxy tactical receiver
  addBox(root, 0.052, 0.068, 0.30, mats.gunmetal, 0, 0.014, -0.06);
  addBox(root, 0.056, 0.036, 0.24, mats.tanCerakote, 0, -0.016, -0.06);
  // Top rail
  addBox(root, 0.028, 0.01, 0.28, mats.darkRail, 0, 0.052, -0.06);
  for (let i = 0; i < 10; i++) {
    addBox(root, 0.031, 0.005, 0.012, mats.steel, 0, 0.057, 0.055 - i * 0.026);
  }
  // Compact suppressor barrel
  addCyl(root, 0.017, 0.017, 0.16, 12, mats.darkRail, 0, 0.016, -0.29);
  // Fold-down front grip
  addBox(root, 0.028, 0.072, 0.032, mats.polymer, 0, -0.058, -0.16, 0.18, 0, 0);
  // Pistol grip
  addBox(root, 0.036, 0.095, 0.046, mats.polymer, 0, -0.075, 0.02, -0.2, 0, 0);
  // Retractable wire stock rails
  addCyl(root, 0.006, 0.006, 0.16, 8, mats.steel, -0.026, 0.01, 0.15);
  addCyl(root, 0.006, 0.006, 0.16, 8, mats.steel, 0.026, 0.01, 0.15);
  addBox(root, 0.054, 0.085, 0.016, mats.polymer, 0, 0.0, 0.23);

  // Open Reflex Red-Dot Sight (center Y = 0.092)
  const optic = new THREE.Group();
  optic.position.set(0, 0.092, -0.02);
  addBox(optic, 0.044, 0.018, 0.072, mats.darkRail, 0, -0.028, 0);
  addBox(optic, 0.007, 0.044, 0.016, mats.gunmetal, -0.023, 0.0, -0.018);
  addBox(optic, 0.007, 0.044, 0.016, mats.gunmetal, 0.023, 0.0, -0.018);
  addBox(optic, 0.052, 0.007, 0.016, mats.gunmetal, 0, 0.024, -0.018);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.042, 0.042), mats.holoGlass);
  glass.position.set(0, 0.0, -0.018);
  optic.add(glass);
  const ret = new THREE.Mesh(new THREE.PlaneGeometry(0.03, 0.03), getHoloReticleMat());
  ret.position.set(0, 0.0, -0.016);
  optic.add(ret);
  root.add(optic);

  // Extended stick magazine
  const mag = new THREE.Group();
  mag.position.set(0, -0.105, -0.045);
  addBox(mag, 0.026, 0.165, 0.038, mats.darkRail, 0, 0, 0, 0.08, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide: null,
    baseMagY: -0.105,
    muzzlePos: new THREE.Vector3(0, 0.016, -0.40),
    ejectPos: new THREE.Vector3(0.036, 0.022, -0.05),
    hipPos: new THREE.Vector3(0.18, -0.145, -0.37),
    hipRot: new THREE.Euler(0.02, -0.07, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.092, -0.22),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

// 3. Glock 19 Tactical (Brushed Metal Blowback Slide + Tritium Sights + Under-Rail Light)
function buildPistol(mats) {
  const root = new THREE.Group();

  addBox(root, 0.038, 0.034, 0.20, mats.polymer, 0, -0.008, -0.02);
  addBox(root, 0.036, 0.11, 0.052, mats.polymer, 0, -0.068, 0.058, -0.24, 0, 0);
  addBox(root, 0.022, 0.007, 0.052, mats.polymer, 0, -0.046, 0.002);
  // Under-barrel tactical weapon light
  addBox(root, 0.03, 0.024, 0.068, mats.darkRail, 0, -0.034, -0.082);
  addCyl(root, 0.011, 0.011, 0.012, 10, mats.steel, 0, -0.034, -0.118);

  // Metallic blowback slide
  const slide = new THREE.Group();
  addBox(slide, 0.041, 0.037, 0.218, mats.gunmetal, 0, 0.025, -0.025);
  for (let i = 0; i < 6; i++) {
    addBox(slide, 0.044, 0.024, 0.005, mats.darkRail, 0, 0.025, 0.03 + i * 0.01);
  }
  addBox(slide, 0.01, 0.016, 0.046, mats.steel, 0.019, 0.031, -0.022);
  // Tritium 3-dot sights
  addBox(slide, 0.008, 0.011, 0.008, mats.darkRail, -0.011, 0.047, 0.075);
  addBox(slide, 0.008, 0.011, 0.008, mats.darkRail, 0.011, 0.047, 0.075);
  addBox(slide, 0.0045, 0.0045, 0.0045, mats.tritium, -0.011, 0.048, 0.079);
  addBox(slide, 0.0045, 0.0045, 0.0045, mats.tritium, 0.011, 0.048, 0.079);
  addBox(slide, 0.007, 0.012, 0.01, mats.darkRail, 0, 0.047, -0.122);
  addBox(slide, 0.0045, 0.0045, 0.0045, mats.tritium, 0, 0.049, -0.118);
  root.add(slide);

  addCyl(root, 0.011, 0.011, 0.035, 10, mats.steel, 0, 0.025, -0.145);

  const mag = new THREE.Group();
  mag.position.set(0, -0.09, 0.068);
  addBox(mag, 0.028, 0.095, 0.042, mats.darkRail, 0, 0, 0, -0.24, 0, 0);
  addBox(mag, 0.036, 0.012, 0.052, mats.tanDark, 0, -0.048, 0.012, -0.24, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide,
    baseMagY: -0.09,
    muzzlePos: new THREE.Vector3(0, 0.025, -0.18),
    ejectPos: new THREE.Vector3(0.034, 0.036, -0.022),
    hipPos: new THREE.Vector3(0.18, -0.15, -0.37),
    hipRot: new THREE.Euler(0.03, -0.07, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.052, -0.29),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

// 4. M24 Tactical Sniper (Olive/Tan Chassis + Fluted Steel Barrel + Tactical Scope + Bipod)
function buildSniper(mats) {
  const root = new THREE.Group();

  addBox(root, 0.056, 0.068, 0.44, mats.oliveChassis, 0, -0.01, -0.04);
  addBox(root, 0.05, 0.095, 0.24, mats.oliveChassis, 0, -0.022, 0.25);
  addBox(root, 0.046, 0.03, 0.11, mats.polymer, 0, 0.032, 0.23);
  addBox(root, 0.038, 0.09, 0.045, mats.polymer, 0, -0.072, 0.12, -0.32, 0, 0);

  // Steel receiver & bolt handle
  addCyl(root, 0.024, 0.024, 0.24, 14, mats.gunmetal, 0, 0.028, -0.02);
  addCyl(root, 0.006, 0.006, 0.06, 8, mats.steel, 0.038, 0.02, 0.03, 0, 0, Math.PI / 2.2);
  const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 10), mats.darkRail);
  boltKnob.position.set(0.066, 0.012, 0.03);
  root.add(boltKnob);

  // Heavy fluted steel barrel + muzzle brake
  addCyl(root, 0.014, 0.018, 0.56, 14, mats.steel, 0, 0.028, -0.42);
  addBox(root, 0.036, 0.028, 0.068, mats.darkRail, 0, 0.028, -0.71);

  // Folded bipod legs
  addCyl(root, 0.008, 0.008, 0.18, 8, mats.darkRail, -0.032, -0.046, -0.36);
  addCyl(root, 0.008, 0.008, 0.18, 8, mats.darkRail, 0.032, -0.046, -0.36);

  // Tactical scope tube + elevation/windage turrets
  addBox(root, 0.028, 0.028, 0.03, mats.darkRail, 0, 0.062, 0.03);
  addBox(root, 0.028, 0.028, 0.03, mats.darkRail, 0, 0.062, -0.10);
  addCyl(root, 0.021, 0.021, 0.30, 14, mats.gunmetal, 0, 0.088, -0.04);
  addCyl(root, 0.032, 0.023, 0.095, 14, mats.darkRail, 0, 0.088, -0.22);
  addCyl(root, 0.026, 0.022, 0.065, 14, mats.darkRail, 0, 0.088, 0.12);
  addCyl(root, 0.011, 0.011, 0.028, 10, mats.steel, 0, 0.114, -0.04, 0, 0, 0);

  const mag = new THREE.Group();
  mag.position.set(0, -0.068, -0.055);
  addBox(mag, 0.034, 0.072, 0.082, mats.darkRail, 0, 0, 0);
  root.add(mag);

  return {
    root,
    mag,
    slide: null,
    baseMagY: -0.068,
    muzzlePos: new THREE.Vector3(0, 0.028, -0.76),
    ejectPos: new THREE.Vector3(0.04, 0.032, 0.01),
    hipPos: new THREE.Vector3(0.20, -0.16, -0.44),
    hipRot: new THREE.Euler(0.02, -0.06, 0.0),
    adsPos: new THREE.Vector3(0.0, -0.088, -0.25),
    adsRot: new THREE.Euler(0, 0, 0)
  };
}

export function buildWeaponModel(id, mats = createWeaponMaterials()) {
  if (id === 'scar') return buildSCAR(mats);
  if (id === 'smg') return buildSMG(mats);
  if (id === 'pistol') return buildPistol(mats);
  if (id === 'sniper') return buildSniper(mats);
  return buildSCAR(mats);
}

export class WeaponRig {
  constructor(camera) {
    this.camera = camera;
    this.mats = createWeaponMaterials();
    this.rig = new THREE.Group();
    this.camera.add(this.rig);

    this.models = {
      scar: buildWeaponModel('scar', this.mats),
      smg: buildWeaponModel('smg', this.mats),
      pistol: buildWeaponModel('pistol', this.mats),
      sniper: buildWeaponModel('sniper', this.mats)
    };

    for (const key of Object.keys(this.models)) {
      this.models[key].root.visible = false;
      this.rig.add(this.models[key].root);
    }

    this.flashTex = makeMuzzleFlashTexture();
    this.muzzleFlash = buildMuzzleFlashGroup(this.flashTex);
    this.rig.add(this.muzzleFlash);

    this.flashLight = new THREE.PointLight(0xffb84d, 0, 3.2, 1.4);
    this.rig.add(this.flashLight);

    // Subtle camera-mounted fill light so weapon PBR catches crisp metallic sheen
    const wpnFill = new THREE.PointLight(0xeef5ff, 1.15, 2.8);
    wpnFill.position.set(0.42, 0.45, 0.35);
    this.camera.add(wpnFill);

    // 3D brass shell casing pool
    this.shellGroup = new THREE.Group();
    this.camera.add(this.shellGroup);
    this.shells = [];
    this.shellGeo = new THREE.CylinderGeometry(0.0055, 0.006, 0.026, 8);
    this.shellGeo.rotateZ(Math.PI / 2);

    this.bloomEnabled = true;
    this.glbLoaded = false;
    this.activeId = 'scar';
    this.setWeaponImmediate('scar');

    // Asynchronously load real sculpted GLB weapon models & hot-swap seamlessly
    this.readyPromise = loadAllWeaponGLBs().then((loaded) => {
      for (const id of Object.keys(this.models)) {
        const glbEntry = cloneWeaponForRig(id);
        if (!glbEntry) continue;
        const old = this.models[id];
        this.rig.remove(old.root);
        glbEntry.root.visible = (id === this.activeId);
        this.rig.add(glbEntry.root);
        this.models[id] = glbEntry;
      }
      this.glbLoaded = Object.keys(loaded).length > 0;
      this.setBloomEnabled(this.bloomEnabled);
      this.setWeaponImmediate(this.activeId);
      return this.glbLoaded;
    });

    // Animation state
    this.recoilZ = 0;
    this.recoilPitch = 0;
    this.recoilRoll = 0;
    this.flashTimer = 0;
    this.slideKick = 0;
    this.adsAmount = 0;
    this.adsTarget = false;
    this.reloadProgress = -1;
    this.reloadDuration = 1.8;
    this.swayX = 0;
    this.swayY = 0;
    this.time = 0;
    this.hiddenForScope = false;

    // Smooth lower/raise weapon swap animation
    this.swapPhase = 'idle'; // idle | lower | raise
    this.swapProgress = 0;
    this.pendingWeaponId = null;
  }

  setWeaponImmediate(id) {
    if (!this.models[id]) return;
    for (const k of Object.keys(this.models)) {
      this.models[k].root.visible = k === id;
      if (this.models[k].mag) this.models[k].mag.position.y = this.models[k].baseMagY;
    }
    this.activeId = id;
    const m = this.models[id];
    this.muzzleFlash.position.copy(m.muzzlePos);
    this.flashLight.position.copy(m.muzzlePos).add(new THREE.Vector3(0, 0.04, 0.08));
    this.swapPhase = 'idle';
    this.swapProgress = 0;
    this.pendingWeaponId = null;
  }

  // Smooth lower off-screen -> switch -> raise from bottom
  swapToWeapon(id) {
    if (!this.models[id]) return;
    if (id === this.activeId && this.swapPhase === 'idle') {
      // Quick raise flourish (e.g. picking up same weapon)
      this.swapPhase = 'raise';
      this.swapProgress = 0;
      return;
    }
    this.pendingWeaponId = id;
    this.swapPhase = 'lower';
    this.swapProgress = 0;
  }

  setADS(active, hideModelForScope = false) {
    this.adsTarget = active;
    this.hiddenForScope = active && hideModelForScope;
  }

  setBloomEnabled(enabled) {
    this.bloomEnabled = !!enabled;
    if (this.muzzleFlash && this.muzzleFlash.userData.bloomHalo) {
      this.muzzleFlash.userData.bloomHalo.visible = this.bloomEnabled;
    }
    this.rig.traverse((o) => {
      if (o.userData && o.userData.isBloomHalo) o.visible = this.bloomEnabled;
    });
  }

  setSway(dx, dy) {
    this.swayX = THREE.MathUtils.clamp(dx, -0.035, 0.035);
    this.swayY = THREE.MathUtils.clamp(dy, -0.035, 0.035);
  }

  getMuzzleWorldPosition(out = new THREE.Vector3()) {
    const m = this.models[this.activeId];
    if (!m) return out;
    out.copy(m.muzzlePos);
    this.rig.updateMatrixWorld(true);
    return this.rig.localToWorld(out);
  }

  triggerShot(weaponCfg) {
    this.recoilZ = Math.min(0.18, this.recoilZ + weaponCfg.recoilKick);
    this.recoilPitch = Math.min(0.28, this.recoilPitch + weaponCfg.recoilPitch);
    this.recoilRoll = (Math.random() - 0.5) * 0.055;
    this.slideKick = 0.048;

    this.flashTimer = 0.09;
    this.muzzleFlash.visible = !this.hiddenForScope;
    const s = weaponCfg.id === 'sniper' ? 1.35 : weaponCfg.id === 'pistol' ? 0.72 : weaponCfg.id === 'smg' ? 0.85 : 1.05;
    this.muzzleFlash.scale.set(s * (0.9 + Math.random() * 0.25), s * (0.9 + Math.random() * 0.25), s);
    this.muzzleFlash.rotation.z = Math.random() * Math.PI * 2;
    this.flashLight.intensity = weaponCfg.id === 'sniper' ? 7.0 : 5.0;

    if (!this.hiddenForScope) {
      this._spawnShell(weaponCfg.id);
    }
  }

  _spawnShell(weaponId) {
    const m = this.models[this.activeId];
    const mesh = new THREE.Mesh(this.shellGeo, this.mats.brass);
    const scale = weaponId === 'sniper' ? 1.35 : weaponId === 'pistol' || weaponId === 'smg' ? 0.85 : 1.05;
    mesh.scale.setScalar(scale);

    const startPos = m.ejectPos.clone();
    this.rig.localToWorld(startPos);
    this.camera.worldToLocal(startPos);
    mesh.position.copy(startPos);
    mesh.rotation.set(Math.random(), Math.random(), Math.random());

    this.shellGroup.add(mesh);
    this.shells.push({
      mesh,
      vel: new THREE.Vector3(
        0.55 + Math.random() * 0.35,
        0.38 + Math.random() * 0.28,
        0.10 + Math.random() * 0.18
      ),
      rotVel: new THREE.Vector3(
        (Math.random() - 0.5) * 26,
        14 + Math.random() * 14,
        (Math.random() - 0.5) * 26
      ),
      life: 0.75
    });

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
    if (m && m.mag) m.mag.position.y = m.baseMagY;
  }

  getActiveShellCount() {
    return this.shells.length;
  }

  update(dt) {
    this.time += dt;
    let m = this.models[this.activeId];
    if (!m) return;

    this.rig.visible = !this.hiddenForScope;

    // Weapon swap lower/raise offset
    let swapY = 0;
    let swapPitch = 0;
    if (this.swapPhase === 'lower') {
      this.swapProgress += dt / 0.19;
      const t = Math.min(1, this.swapProgress);
      swapY = -0.34 * t * t;
      swapPitch = -0.45 * t;
      if (this.swapProgress >= 1) {
        if (this.pendingWeaponId) {
          this.setWeaponImmediate(this.pendingWeaponId);
          m = this.models[this.activeId];
        }
        this.swapPhase = 'raise';
        this.swapProgress = 0;
      }
    } else if (this.swapPhase === 'raise') {
      this.swapProgress += dt / 0.24;
      const t = 1 - Math.min(1, this.swapProgress);
      swapY = -0.34 * t * t;
      swapPitch = -0.35 * t;
      if (this.swapProgress >= 1) {
        this.swapPhase = 'idle';
        this.swapProgress = 0;
      }
    }

    const adsGoal = this.adsTarget && this.reloadProgress < 0 && this.swapPhase === 'idle' ? 1 : 0;
    this.adsAmount += (adsGoal - this.adsAmount) * Math.min(1, dt * 13);

    const decay = Math.exp(-dt * 16);
    this.recoilZ *= decay;
    this.recoilPitch *= decay;
    this.recoilRoll *= decay;
    this.slideKick *= Math.exp(-dt * 24);
    if (m.slide) m.slide.position.z = (m.baseSlideZ || 0) + this.slideKick;

    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      if (this.flashTimer <= 0) {
        this.muzzleFlash.visible = false;
        this.flashLight.intensity = 0;
      }
    }

    const breathAmp = 1 - this.adsAmount * 0.85;
    const bx = Math.sin(this.time * 1.9) * 0.004 * breathAmp;
    const by = Math.cos(this.time * 3.8) * 0.0028 * breathAmp;

    let relX = 0, relY = 0, relRoll = 0, relPitch = 0;
    if (this.reloadProgress >= 0) {
      this.reloadProgress += dt / this.reloadDuration;
      const p = Math.min(1, this.reloadProgress);
      const tiltEnv = Math.sin(p * Math.PI);
      relRoll = 0.52 * tiltEnv;
      relPitch = -0.22 * tiltEnv;
      relY = -0.06 * tiltEnv;
      relX = -0.04 * tiltEnv;

      if (m.mag) {
        if (p < 0.35) m.mag.position.y = m.baseMagY - (p / 0.35) * 0.22;
        else if (p < 0.65) m.mag.position.y = m.baseMagY - 0.22;
        else m.mag.position.y = m.baseMagY - (1 - (p - 0.65) / 0.35) * 0.22;
      }
      if (this.reloadProgress >= 1) {
        this.reloadProgress = -1;
        if (m.mag) m.mag.position.y = m.baseMagY;
      }
    }

    const pos = m.hipPos.clone().lerp(m.adsPos, this.adsAmount);
    pos.x += bx + this.swayX * breathAmp + relX;
    pos.y += by + this.swayY * breathAmp + relY + swapY;
    pos.z += this.recoilZ;

    const rx = THREE.MathUtils.lerp(m.hipRot.x, m.adsRot.x, this.adsAmount) + this.recoilPitch + relPitch + swapPitch;
    const ry = THREE.MathUtils.lerp(m.hipRot.y, m.adsRot.y, this.adsAmount);
    const rz = THREE.MathUtils.lerp(m.hipRot.z, m.adsRot.z, this.adsAmount) + this.recoilRoll + relRoll;

    this.rig.position.copy(pos);
    this.rig.rotation.set(rx, ry, rz);

    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.shellGroup.remove(s.mesh);
        this.shells.splice(i, 1);
        continue;
      }
      s.vel.y -= 3.8 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      s.mesh.rotation.x += s.rotVel.x * dt;
      s.mesh.rotation.y += s.rotVel.y * dt;
      s.mesh.rotation.z += s.rotVel.z * dt;
    }
  }
}
