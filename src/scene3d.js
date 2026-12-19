import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { getGlowTexture } from './modelLoader.js';
import { WeaponRig } from './weapons3d.js';
import { PickupManager } from './pickups3d.js';
import { createWeaponMaterials } from './pbrTextures.js';
import { BASE_FOV } from './config.js';
import { computeAlignedFov } from './camera.js';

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
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildDemoCorridor() {
  const group = new THREE.Group();

  const floorTex = makeGridTexture('#1a202a', '#283140', '#354155');
  floorTex.repeat.set(14, 14);
  const wallTex = makeGridTexture('#232a36', '#313a4b', '#3f4b61');
  wallTex.repeat.set(10, 3);

  const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.65, metalness: 0.3 });
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.72, metalness: 0.2 });
  const ceilMat = new THREE.MeshStandardMaterial({ color: 0x13171e, roughness: 0.9 });
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x313a48, roughness: 0.55, metalness: 0.45 });
  const stripMat = new THREE.MeshBasicMaterial({ color: 0xcce2ff });
  const orangeStrip = new THREE.MeshBasicMaterial({ color: 0xff9838 });

  const R = 22;
  const H = 6.2;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.65;
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(R * 2, R * 2), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H - 1.65;
  group.add(ceil);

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
  const mats = createWeaponMaterials();
  const bodyMat = mats.gunmetal.clone();
  const accentMat = new THREE.MeshStandardMaterial({
    color: type === 'bot' ? 0xd84315 : 0xef5350,
    emissive: type === 'bot' ? 0x601400 : 0x801010,
    emissiveIntensity: 0.9,
    metalness: 0.5,
    roughness: 0.3
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff2b2b });
  const rotorMat = new THREE.MeshBasicMaterial({ color: 0xb0bec5, transparent: true, opacity: 0.65, side: THREE.DoubleSide });

  const rotors = [];
  if (type === 'drone') {
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.44, 1), bodyMat);
    core.scale.set(1.25, 0.68, 1.12);
    g.add(core);

    const armorCap = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.14, 0.52), mats.tanDark);
    armorCap.position.set(0, 0.24, 0);
    g.add(armorCap);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 14), eyeMat);
    eye.position.set(0, -0.02, 0.38);
    g.add(eye);

    const armOffsets = [[-0.64, 0.14, -0.46], [0.64, 0.14, -0.46], [-0.64, 0.14, 0.46], [0.64, 0.14, 0.46]];
    for (const [ax, ay, az] of armOffsets) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.08, 0.1), mats.steel);
      arm.position.set(ax * 0.55, ay * 0.7, az * 0.55);
      arm.lookAt(ax, ay, az);
      g.add(arm);

      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.15, 10), accentMat);
      pod.position.set(ax, ay, az);
      g.add(pod);

      const blade = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.35, 14), rotorMat);
      blade.rotation.x = Math.PI / 2;
      blade.position.set(ax, ay + 0.09, az);
      g.add(blade);
      rotors.push(blade);
    }
  } else {
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.06, 0.56), bodyMat);
    g.add(torso);
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.38, 0.62), accentMat);
    chest.position.set(0, 0.1, 0);
    g.add(chest);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.34, 0.44), mats.steel);
    head.position.set(0, 0.73, 0);
    g.add(head);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.46), eyeMat);
    visor.position.set(0, 0.75, 0.02);
    g.add(visor);
    const leftPod = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.56, 12), mats.tanDark);
    leftPod.rotation.x = Math.PI / 2;
    leftPod.position.set(-0.62, 0.25, 0.1);
    g.add(leftPod);
    const rightPod = leftPod.clone();
    rightPod.position.x = 0.62;
    g.add(rightPod);
  }

  const laserGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1)
  ]);
  const laserMat = new THREE.LineBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.9 });
  const laser = new THREE.Line(laserGeo, laserMat);
  laser.visible = false;

  // Crisp floating red HP bar above enemy
  const hpBg = new THREE.Mesh(
    new THREE.PlaneGeometry(0.96, 0.11),
    new THREE.MeshBasicMaterial({ color: 0x0a0d12, transparent: true, opacity: 0.78, side: THREE.DoubleSide })
  );
  hpBg.position.set(0, type === 'bot' ? 1.18 : 0.66, 0);
  g.add(hpBg);

  const hpFill = new THREE.Mesh(
    new THREE.PlaneGeometry(0.90, 0.075),
    new THREE.MeshBasicMaterial({ color: 0xff3b30, side: THREE.DoubleSide })
  );
  hpFill.position.set(0, type === 'bot' ? 1.18 : 0.66, 0.01);
  g.add(hpFill);

  return { group: g, rotors, laser, hpFill, bodyMat };
}

const BASE = (import.meta.env && import.meta.env.BASE_URL) ? import.meta.env.BASE_URL : './';

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderCount = 0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    // Real self-shadowing (tight frustum on camera-following key light)
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.graphicsQuality = 'high';
    this.bloomEnabled = true;
    this.hdriLoaded = false;

    // Instant fallback environment via RoomEnvironment so startup is never blocked
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    this.envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 1.15;

    // Load real Poly Haven CC0 1K HDRI (studio_small_09_1k.hdr) asynchronously
    this.hdriPromise = new Promise((resolve) => {
      const rgbe = new RGBELoader();
      rgbe.setDataType(THREE.HalfFloatType);
      rgbe.load(
        BASE + 'env/studio_small_09_1k.hdr',
        (hdrTex) => {
          const envRT = pmrem.fromEquirectangular(hdrTex);
          const oldEnv = this.envTex;
          this.envTex = envRT.texture;
          this.scene.environment = this.envTex;
          this.scene.environmentIntensity = this.graphicsQuality === 'high' ? 1.25 : 1.05;
          hdrTex.dispose();
          if (oldEnv) oldEnv.dispose();
          pmrem.dispose();
          this.hdriLoaded = true;
          resolve(true);
        },
        undefined,
        (err) => {
          console.warn('[AR-Combat] HDRI fallback to RoomEnvironment:', err);
          pmrem.dispose();
          resolve(false);
        }
      );
    });

    this.camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.04, 80);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    // Dynamic ambient & rim lights
    const hemi = new THREE.HemisphereLight(0xeef4ff, 0x262d3a, 0.85);
    this.scene.add(hemi);
    const rim = new THREE.DirectionalLight(0x7cb8ff, 0.75);
    rim.position.set(-6, 4, -7);
    this.scene.add(rim);

    // Tight camera-following key DirectionalLight for crisp weapon self-shadowing (1024x1024)
    this.shadowKeyLight = new THREE.DirectionalLight(0xfff6e8, 1.55);
    this.shadowKeyLight.position.set(0.85, 1.35, 0.75);
    this.shadowKeyLight.castShadow = true;
    this.shadowKeyLight.shadow.mapSize.set(1024, 1024);
    this.shadowKeyLight.shadow.camera.near = 0.2;
    this.shadowKeyLight.shadow.camera.far = 4.2;
    this.shadowKeyLight.shadow.camera.left = -0.85;
    this.shadowKeyLight.shadow.camera.right = 0.85;
    this.shadowKeyLight.shadow.camera.top = 0.85;
    this.shadowKeyLight.shadow.camera.bottom = -0.85;
    this.shadowKeyLight.shadow.bias = -0.0005;
    this.shadowKeyLight.shadow.normalBias = 0.015;
    this.shadowKeyTarget = new THREE.Object3D();
    this.shadowKeyTarget.position.set(0, -0.12, -0.55);
    this.camera.add(this.shadowKeyLight);
    this.camera.add(this.shadowKeyTarget);
    this.shadowKeyLight.target = this.shadowKeyTarget;

    this.demoRoom = buildDemoCorridor();
    this.demoRoom.visible = false;
    this.scene.add(this.demoRoom);

    // First-person 3D weapon rig (child of camera)
    this.weapons = new WeaponRig(this.camera);

    // World-anchored 3D floating pickups (child of scene — gyro world space!)
    this.pickups = new PickupManager(this.scene);

    // Co-op virtual enemies, tracers & sparks (world space)
    this.enemyRoot = new THREE.Group();
    this.scene.add(this.enemyRoot);
    this.enemies = new Map();
    this.particles = [];
    this.tracers = [];
    this.partGeo = new THREE.BoxGeometry(0.10, 0.10, 0.10);
    this.tracerGeo = new THREE.CylinderGeometry(0.012, 0.006, 1.0, 6);
    this.tracerGeo.rotateX(Math.PI / 2);

    // v0.6.0: Synchronized camera zoom <-> 3D FOV alignment & WebXR surface anchoring
    this.baseCameraVFov = BASE_FOV;
    this.currentZoom = 1;
    this.targetZoom = 1;
    this.videoW = 1280;
    this.videoH = 720;
    this.cameraOverlayAligned = false;
    this.onZoomFrame = null;
    this.targetFov = BASE_FOV;
    this.camera.fov = this.targetFov;
    this.camera.updateProjectionMatrix();

    // WebXR surface placement reticle & persistent anchored 3D objects
    this.arAnchorRoot = new THREE.Group();
    this.scene.add(this.arAnchorRoot);
    this.anchoredObjects = new Map();
    const retGroup = new THREE.Group();
    const retRing = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.145, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x22e6b8, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
    );
    const retDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.025, 16).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
    );
    retGroup.add(retRing, retDot);
    retGroup.visible = false;
    this.surfaceReticle = retGroup;
    this.arAnchorRoot.add(this.surfaceReticle);

    this.demoVisible = false;
    this.glowFlashes = [];
    this.readyPromise = Promise.all([this.hdriPromise, this.weapons.readyPromise]);

    window.addEventListener('resize', () => this.resize());
  }

  setGraphicsQuality(quality) {
    const high = quality !== 'medium';
    this.graphicsQuality = high ? 'high' : 'medium';
    this.bloomEnabled = high;
    this.renderer.shadowMap.enabled = high;
    this.shadowKeyLight.castShadow = high;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1.5));
    this.scene.environmentIntensity = high ? 1.25 : 1.05;
    this.weapons.setBloomEnabled(high);
    this.pickups.setBloomEnabled(high);
  }

  getAlignedFov(zoom = this.currentZoom) {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    if (!this.cameraOverlayAligned) {
      const z = Math.max(1, Number(zoom) || 1);
      return Math.max(8, Math.min(110, 2 * Math.atan(Math.tan((this.baseCameraVFov * Math.PI / 180) / 2) / z) * (180 / Math.PI)));
    }
    return computeAlignedFov(this.baseCameraVFov, zoom, this.videoW, this.videoH, w, h);
  }

  syncOverlayDimensions(videoW, videoH, aligned = this.cameraOverlayAligned) {
    this.cameraOverlayAligned = !!aligned;
    if (videoW > 0 && videoH > 0) {
      this.videoW = videoW;
      this.videoH = videoH;
    }
    if (this.cameraOverlayAligned) {
      this.targetFov = this.getAlignedFov(this.targetZoom);
      this.camera.fov = this.getAlignedFov(this.currentZoom);
      this.camera.updateProjectionMatrix();
    }
  }

  setZoomTarget(zoom, immediate = false, demoFovOverride = null) {
    const z = Math.max(1, Math.min(4, Number(zoom) || 1));
    this.targetZoom = z;
    this.targetFov = (!this.cameraOverlayAligned && demoFovOverride !== null)
      ? demoFovOverride
      : this.getAlignedFov(z);
    if (immediate) {
      this.currentZoom = z;
      this.camera.fov = this.targetFov;
      this.camera.updateProjectionMatrix();
      if (this.onZoomFrame) this.onZoomFrame(this.currentZoom);
    }
  }

  setSurfaceReticlePose(pose) {
    if (!pose || !pose.position) {
      this.surfaceReticle.visible = false;
      return;
    }
    this.surfaceReticle.visible = true;
    this.surfaceReticle.position.set(pose.position.x, pose.position.y, pose.position.z);
    if (pose.orientation) {
      this.surfaceReticle.quaternion.set(pose.orientation.x, pose.orientation.y, pose.orientation.z, pose.orientation.w);
    }
  }

  addAnchoredObject(anchor) {
    if (!anchor || !anchor.position) return null;
    const group = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.2, 0.05, 16),
      new THREE.MeshStandardMaterial({ color: 0x1d2a3a, metalness: 0.7, roughness: 0.3 })
    );
    base.position.y = 0.025;
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.12, 0),
      new THREE.MeshStandardMaterial({ color: 0x22e6b8, emissive: 0x0c7a62, emissiveIntensity: 0.9, metalness: 0.3, roughness: 0.2 })
    );
    core.position.y = 0.24;
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.21, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x22e6b8, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })
    );
    halo.position.y = 0.01;
    group.add(base, core, halo);
    group.position.set(anchor.position.x, anchor.position.y, anchor.position.z);
    if (anchor.orientation) {
      group.quaternion.set(anchor.orientation.x, anchor.orientation.y, anchor.orientation.z, anchor.orientation.w);
    }
    this.arAnchorRoot.add(group);
    const rec = { id: anchor.id, group, core, anchor };
    this.anchoredObjects.set(anchor.id, rec);
    return rec;
  }

  clearAnchoredObjects() {
    for (const rec of this.anchoredObjects.values()) {
      this.arAnchorRoot.remove(rec.group);
    }
    this.anchoredObjects.clear();
    this.surfaceReticle.visible = false;
  }

  getAnchoredObjects() {
    return Array.from(this.anchoredObjects.values()).map((r) => ({
      id: r.id,
      position: { x: r.group.position.x, y: r.group.position.y, z: r.group.position.z },
    }));
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    if (this.cameraOverlayAligned) {
      this.targetFov = this.getAlignedFov(this.targetZoom);
      this.camera.fov = this.getAlignedFov(this.currentZoom);
    }
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  setDemoMode(enabled) {
    this.demoVisible = enabled;
    this.demoRoom.visible = enabled;
    if (enabled) {
      this.scene.fog = new THREE.FogExp2(0x11161f, 0.025);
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

  // Project a 3D world point to normalized screen coords { x: 0..1, y: 0..1, visible }
  projectToScreen(worldPos) {
    this.camera.updateMatrixWorld(true);
    const v = worldPos.clone().project(this.camera);
    return {
      x: (v.x + 1) * 0.5,
      y: (1 - v.y) * 0.5,
      visible: v.z < 1
    };
  }

  // Glowing tracer streak flying from barrel tip toward target
  spawnTracer(startWorld, endWorld, colorHex = 0xffd54f) {
    const dir = endWorld.clone().sub(startWorld);
    const totalDist = Math.max(1.5, dir.length());
    dir.normalize();
    const len = Math.min(2.8, totalDist * 0.45);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.tracerGeo, mat);
    mesh.scale.set(1, 1, len);
    mesh.position.copy(startWorld).addScaledVector(dir, len * 0.55);
    mesh.lookAt(endWorld);
    // Alpha-preserving selective bloom outer sheath on tracer
    if (this.bloomEnabled) {
      const bloomMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const bloomMesh = new THREE.Mesh(this.tracerGeo, bloomMat);
      bloomMesh.scale.set(3.4, 3.4, 1.05);
      mesh.add(bloomMesh);
    }
    this.enemyRoot.add(mesh);
    this.tracers.push({
      mesh,
      dir,
      speed: 75,
      remaining: Math.max(0.08, Math.min(0.24, totalDist / 75)),
      life: 0.14
    });
  }

  spawnHitSparks(pos) {
    this.spawnGlowFlash(pos, 0xffd54f, 0.95, 0.16);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xffeb3b : 0xff7043 });
      const m = new THREE.Mesh(this.partGeo, mat);
      m.scale.setScalar(0.55);
      m.position.copy(pos);
      this.enemyRoot.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.1) * 5, (Math.random() - 0.5) * 6),
        life: 0.25 + Math.random() * 0.15
      });
    }
  }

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
    if (e) {
      e.hitFlash = 0.14;
      this.spawnHitSparks(e.mesh.group.position);
    }
  }

  spawnGlowFlash(pos, colorHex = 0xff9838, size = 1.6, life = 0.28) {
    if (!this.bloomEnabled) return;
    const mat = new THREE.SpriteMaterial({
      map: getGlowTexture(),
      color: colorHex,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const sp = new THREE.Sprite(mat);
    sp.position.copy(pos);
    sp.scale.set(size, size, 1);
    this.enemyRoot.add(sp);
    this.glowFlashes.push({ sprite: sp, life, maxLife: life, baseSize: size });
  }

  spawnExplosion(pos) {
    this.spawnGlowFlash(pos, 0xff8c24, 2.4, 0.36);
    const palette = [0xff5722, 0xff9800, 0xffeb3b, 0xffffff];
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: palette[i % palette.length] });
      const m = new THREE.Mesh(this.partGeo, mat);
      m.position.copy(pos);
      this.enemyRoot.add(m);
      this.particles.push({
        mesh: m,
        vel: new THREE.Vector3((Math.random() - 0.5) * 10, (Math.random() - 0.15) * 9, (Math.random() - 0.5) * 10),
        life: 0.45 + Math.random() * 0.4
      });
    }
  }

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
    if (Math.abs(this.currentZoom - this.targetZoom) > 0.002) {
      this.currentZoom += (this.targetZoom - this.currentZoom) * Math.min(1, dt * 14);
      if (Math.abs(this.currentZoom - this.targetZoom) <= 0.002) this.currentZoom = this.targetZoom;
      if (this.cameraOverlayAligned) {
        this.camera.fov = this.getAlignedFov(this.currentZoom);
        this.targetFov = this.getAlignedFov(this.targetZoom);
      } else {
        this.camera.fov += (this.targetFov - this.camera.fov) * Math.min(1, dt * 14);
      }
      this.camera.updateProjectionMatrix();
      if (this.onZoomFrame) this.onZoomFrame(this.currentZoom);
    } else if (Math.abs(this.camera.fov - this.targetFov) > 0.05) {
      this.camera.fov += (this.targetFov - this.camera.fov) * Math.min(1, dt * 14);
      this.camera.updateProjectionMatrix();
    }

    for (const rec of this.anchoredObjects.values()) {
      rec.core.rotation.y += dt * 1.8;
      rec.core.position.y = 0.24 + Math.sin(now * 0.004) * 0.03;
    }

    this.weapons.update(dt);

    // Update alpha-preserving bloom glow flashes
    for (let i = this.glowFlashes.length - 1; i >= 0; i--) {
      const gf = this.glowFlashes[i];
      gf.life -= dt;
      if (gf.life <= 0) {
        this.enemyRoot.remove(gf.sprite);
        gf.sprite.material.dispose();
        this.glowFlashes.splice(i, 1);
        continue;
      }
      const frac = gf.life / gf.maxLife;
      gf.sprite.material.opacity = frac * 0.9;
      const s = gf.baseSize * (1.35 - frac * 0.35);
      gf.sprite.scale.set(s, s, 1);
    }

    // Update glowing tracer streaks
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.enemyRoot.remove(tr.mesh);
        tr.mesh.material.dispose();
        this.tracers.splice(i, 1);
        continue;
      }
      tr.mesh.position.addScaledVector(tr.dir, tr.speed * dt);
      tr.mesh.material.opacity = Math.min(1, tr.life * 8);
    }

    // Animate virtual enemies
    for (const e of this.enemies.values()) {
      e.pos.lerp(e.targetPos, Math.min(1, dt * 8));
      const bob = Math.sin(now * 0.003 + e.pos.x) * 0.16;
      e.mesh.group.position.set(e.pos.x, e.pos.y + bob, e.pos.z);
      e.mesh.group.lookAt(this.camera.position.x, e.pos.y + bob, this.camera.position.z);

      for (const r of e.mesh.rotors) r.rotation.z += dt * 28;

      const frac = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHp)));
      e.mesh.hpFill.scale.x = frac;
      e.mesh.hpFill.position.x = -(1 - frac) * 0.45;

      if (e.hitFlash > 0) {
        e.hitFlash -= dt;
        e.mesh.bodyMat.emissive.setHex(e.hitFlash > 0 ? 0xffbb66 : 0x000000);
        e.mesh.bodyMat.emissiveIntensity = e.hitFlash > 0 ? 0.85 : 0;
      }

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

    // WebXR: render straight to the XR framebuffer while presenting (no post-processing pass).
    this.renderer.render(this.scene, this.camera);
    this.renderCount = (this.renderCount || 0) + 1;
  }
}
