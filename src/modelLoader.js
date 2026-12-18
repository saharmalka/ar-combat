import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) ? import.meta.env.BASE_URL : './';

// Real sculpted GLB weapon models (CC BY 4.0, see CREDITS.md)
// Each entry maps our weaponId -> GLB path, gun root node name, optic mount, and normalized scale/pose.
const WEAPON_GLB_SPECS = {
  scar: {
    url: BASE + 'models/scarl.glb',
    gunNode: 'Gun_scarl',
    scale: 0.72,
    optic: 'HoloOptic',
    opticPos: [0, 0.205, -0.04],
    opticScale: 0.95,
    reticleColor: 0xff2b3a,
    reticleLocal: [0, 0.214, -0.04],
    // First-person framing (bottom-right) & ADS (camera right behind EoTech glass, red dot dead-center inside window!)
    hipPos: [0.22, -0.22, -0.44],
    hipRot: [0.015, 0.04, 0.0],
    adsPos: [0.0, -0.155, -0.06],
    adsRot: [0, 0, 0]
  },
  smg: {
    url: BASE + 'models/mp5a5.glb',
    gunNode: 'Gun_mp5a5',
    scale: 0.72,
    optic: 'MicroOptic',
    opticPos: [0, 0.185, -0.08],
    opticScale: 0.82,
    reticleColor: 0x00ffaa,
    reticleLocal: [0, 0.212, -0.08],
    hipPos: [0.21, -0.22, -0.42],
    hipRot: [0.015, 0.045, 0.0],
    adsPos: [0.0, -0.153, -0.29],
    adsRot: [0, 0, 0]
  },
  pistol: {
    url: BASE + 'models/p226.glb',
    gunNode: 'Gun_p226',
    scale: 1.15,
    optic: null,
    reticleColor: 0x00ffaa,
    reticleLocal: [0, 0.11, -0.04],
    hipPos: [0.18, -0.18, -0.46],
    hipRot: [0.02, 0.09, 0.0],
    adsPos: [0.0, -0.115, -0.36],
    adsRot: [0, 0, 0]
  },
  sniper: {
    url: BASE + 'models/m24.glb',
    gunNode: 'Gun_m24',
    scale: 0.68,
    optic: null, // M24 GLB already includes sculpted tactical scope + glass lens!
    reticleColor: 0xff2b3a,
    reticleLocal: [0, 0.156, 0.1],
    hipPos: [0.24, -0.23, -0.46],
    hipRot: [0.015, 0.035, 0.0],
    adsPos: [0.0, -0.12, -0.28],
    adsRot: [0, 0, 0]
  }
};

const BLANK_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

let _loader = null;
function getLoader() {
  if (!_loader) {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      // Unused FPArms external textures are omitted since AR Combat renders standalone floating weapons
      if (/arms_(basecolor|normal)\.webp$/i.test(url)) return BLANK_1PX;
      return url;
    });
    _loader = new GLTFLoader(manager);
    _loader.setMeshoptDecoder(MeshoptDecoder);
  }
  return _loader;
}

// Create a soft radial glow texture for alpha-preserving selective bloom sprites
let _glowTex = null;
export function getGlowTexture() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,255,255,1.0)');
  g.addColorStop(0.22, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  _glowTex.colorSpace = THREE.SRGBColorSpace;
  return _glowTex;
}

// Build a crisp glowing holographic reticle (dot + outer ring + soft bloom halo)
function buildHoloReticle(colorHex = 0xff2b3a) {
  const g = new THREE.Group();
  g.name = 'HoloReticle';

  // Translucent lightly tinted optic glass pane
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(0.038, 0.028),
    new THREE.MeshPhysicalMaterial({
      color: 0x77b8ff,
      transparent: true,
      opacity: 0.14,
      roughness: 0.06,
      metalness: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  g.add(glass);

  // Crisp glowing center dot
  const dot = new THREE.Mesh(
    new THREE.CircleGeometry(0.0022, 16),
    new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.98,
      depthTest: false
    })
  );
  dot.position.z = 0.001;
  g.add(dot);

  // Crisp outer holographic ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.0072, 0.0086, 28),
    new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.82,
      depthTest: false
    })
  );
  ring.position.z = 0.001;
  g.add(ring);

  // Soft additive bloom halo (alpha-preserving!)
  const haloMat = new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: colorHex,
    transparent: true,
    opacity: 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false
  });
  const halo = new THREE.Sprite(haloMat);
  halo.scale.set(0.032, 0.032, 1);
  halo.position.z = 0.0015;
  halo.userData.isBloomHalo = true;
  g.add(halo);

  return g;
}

function enhanceWeaponMaterials(root) {
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) {
        m.envMapIntensity = 1.25;
        // Ensure metallic gunmetal parts aren't overly dull
        if (m.roughness !== undefined && m.roughness > 0.88) m.roughness = 0.78;
        m.needsUpdate = true;
      }
    }
  });
}

const _cache = {
  opticsScene: null,
  weapons: {}, // weaponId -> { template, spec, muzzlePos, ejectPos }
  loadPromise: null,
  ready: false
};

function extractOpticClone(opticName) {
  if (!_cache.opticsScene || !opticName) return null;
  const src = _cache.opticsScene.getObjectByName(opticName);
  if (!src) return null;
  const clone = src.clone(true);
  clone.position.set(0, 0, 0);
  clone.rotation.set(0, 0, 0);
  clone.scale.setScalar(1);
  enhanceWeaponMaterials(clone);
  return clone;
}

export function loadAllWeaponGLBs() {
  if (_cache.loadPromise) return _cache.loadPromise;
  const loader = getLoader();

  _cache.loadPromise = (async () => {
    // Load optics first so we can mount HoloOptic / MicroOptic onto SCAR-L and MP5A5
    try {
      const optGltf = await loader.loadAsync(BASE + 'models/optics.glb');
      _cache.opticsScene = optGltf.scene;
    } catch (err) {
      console.warn('[AR-Combat] Failed to load optics.glb:', err);
    }

    await Promise.all(
      Object.entries(WEAPON_GLB_SPECS).map(async ([id, spec]) => {
        try {
          const gltf = await loader.loadAsync(spec.url);
          const gunSrc = gltf.scene.getObjectByName(spec.gunNode) || gltf.scene;

          // Build clean floating weapon root (ZERO arms/hands!)
          const root = new THREE.Group();
          root.name = 'GLBWeapon_' + id;

          const gunClone = gunSrc.clone(true);
          gunClone.position.set(0, 0, 0);
          gunClone.rotation.set(0, 0, 0);
          gunClone.scale.setScalar(spec.scale);
          enhanceWeaponMaterials(gunClone);
          root.add(gunClone);

          // Mount sculpted optic if specified (EoTech EXPS3-0 on SCAR-L, Micro Red Dot on MP5A5)
          if (spec.optic) {
            const optic = extractOpticClone(spec.optic);
            if (optic) {
              optic.position.set(...spec.opticPos);
              optic.scale.setScalar(spec.opticScale);
              gunClone.add(optic);
            }
          }

          // Add glowing holographic reticle for ADS sights (SCAR-L, MP5A5)
          let holoReticle = null;
          if (spec.optic) {
            holoReticle = buildHoloReticle(spec.reticleColor);
            holoReticle.position.set(...spec.reticleLocal);
            gunClone.add(holoReticle);
          }

          // Compute exact muzzle & ejection port positions in root space
          root.updateMatrixWorld(true);
          const muzzleNode = gunClone.getObjectByName('MuzzleSocket');
          const ejectNode = gunClone.getObjectByName('EjectionPort');
          const muzzlePos = muzzleNode
            ? muzzleNode.position.clone().multiplyScalar(spec.scale)
            : new THREE.Vector3(0, 0.08 * spec.scale, -0.7 * spec.scale);
          const ejectPos = ejectNode
            ? ejectNode.position.clone().multiplyScalar(spec.scale)
            : new THREE.Vector3(0.05 * spec.scale, 0.09 * spec.scale, 0.04 * spec.scale);

          _cache.weapons[id] = {
            template: root,
            spec,
            muzzlePos,
            ejectPos
          };
        } catch (err) {
          console.warn('[AR-Combat] Failed to load GLB for ' + id + ':', err);
        }
      })
    );

    _cache.ready = Object.keys(_cache.weapons).length > 0;
    return _cache.weapons;
  })();

  return _cache.loadPromise;
}

export function isWeaponGLBReady() {
  return _cache.ready;
}

export function getLoadedWeaponEntry(weaponId) {
  return _cache.weapons[weaponId] || null;
}

// Clone a loaded GLB weapon for first-person WeaponRig
export function cloneWeaponForRig(weaponId) {
  const entry = _cache.weapons[weaponId];
  if (!entry) return null;
  const root = entry.template.clone(true);
  const mag = root.getObjectByName('Magazine') || null;
  const slide = weaponId === 'pistol' ? (root.getObjectByName('ChargingHandle') || null) : null;
  const holoReticle = root.getObjectByName('HoloReticle') || null;
  return {
    root,
    mag,
    baseMagY: mag ? mag.position.y : 0,
    slide,
    baseSlideZ: slide ? slide.position.z : 0,
    holoReticle,
    muzzlePos: entry.muzzlePos.clone(),
    ejectPos: entry.ejectPos.clone(),
    hipPos: new THREE.Vector3(...entry.spec.hipPos),
    hipRot: new THREE.Euler(...entry.spec.hipRot),
    adsPos: new THREE.Vector3(...entry.spec.adsPos),
    adsRot: new THREE.Euler(...entry.spec.adsRot),
    isGLB: true
  };
}

// Clone a loaded GLB weapon centered at origin for floating 3D AR pickups
export function cloneWeaponForPickup(weaponId) {
  const entry = _cache.weapons[weaponId];
  if (!entry) return null;
  const wrapper = new THREE.Group();
  const clone = entry.template.clone(true);
  // Center bounding box around (0, 0, 0) for smooth spinning in 3D AR space
  clone.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(clone);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(0.001, size.x, size.y, size.z);
  const targetLen = weaponId === 'pistol' ? 0.55 : (weaponId === 'sniper' ? 1.15 : 0.95);
  const s = targetLen / maxDim;
  clone.position.sub(center);
  const inner = new THREE.Group();
  inner.add(clone);
  inner.scale.setScalar(s);
  // Disable shadow casting on floating world pickups for crisp mobile FPS
  inner.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
    }
  });
  wrapper.add(inner);
  return wrapper;
}
