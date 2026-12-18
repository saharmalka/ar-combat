import * as THREE from 'three';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function makeBrushedMetalMaps(baseHex, scratchHex, grainAmt = 14) {
  const size = 256;
  const col = makeCanvas(size, size);
  const cctx = col.getContext('2d');
  cctx.fillStyle = baseHex;
  cctx.fillRect(0, 0, size, size);

  const bump = makeCanvas(size, size);
  const bctx = bump.getContext('2d');
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  const rough = makeCanvas(size, size);
  const rctx = rough.getContext('2d');
  rctx.fillStyle = '#686868';
  rctx.fillRect(0, 0, size, size);

  // Brushed horizontal streaks
  for (let i = 0; i < 420; i++) {
    const y = Math.random() * size;
    const x = Math.random() * size;
    const len = 18 + Math.random() * 85;
    const a = 0.04 + Math.random() * 0.08;
    cctx.fillStyle = i % 2 === 0 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    cctx.fillRect(x, y, len, 1);
    bctx.fillStyle = i % 2 === 0 ? 'rgba(200,200,200,0.18)' : 'rgba(60,60,60,0.18)';
    bctx.fillRect(x, y, len, 1);
    rctx.fillStyle = i % 2 === 0 ? 'rgba(155,155,155,0.15)' : 'rgba(70,70,70,0.15)';
    rctx.fillRect(x, y, len, 1.5);
  }

  // Subtle edge-wear micro scratches
  cctx.strokeStyle = scratchHex;
  cctx.lineWidth = 1;
  for (let i = 0; i < grainAmt; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    cctx.beginPath();
    cctx.moveTo(x, y);
    cctx.lineTo(x + (Math.random() - 0.5) * 26, y + (Math.random() - 0.5) * 14);
    cctx.stroke();
  }

  // Panel seam / wear border
  cctx.strokeStyle = 'rgba(255,255,255,0.12)';
  cctx.lineWidth = 2;
  cctx.strokeRect(2, 2, size - 4, size - 4);

  const map = new THREE.CanvasTexture(col);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;

  const bumpMap = new THREE.CanvasTexture(bump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;

  const roughnessMap = new THREE.CanvasTexture(rough);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;

  return { map, bumpMap, roughnessMap };
}

function makePolymerGripMaps(baseHex) {
  const size = 128;
  const col = makeCanvas(size, size);
  const cctx = col.getContext('2d');
  cctx.fillStyle = baseHex;
  cctx.fillRect(0, 0, size, size);

  const bump = makeCanvas(size, size);
  const bctx = bump.getContext('2d');
  bctx.fillStyle = '#707070';
  bctx.fillRect(0, 0, size, size);

  // Stippled diamond knurling pattern
  for (let y = 0; y < size; y += 6) {
    for (let x = 0; x < size; x += 6) {
      const off = (y / 6) % 2 === 0 ? 0 : 3;
      cctx.fillStyle = 'rgba(255,255,255,0.05)';
      cctx.fillRect(x + off, y, 2, 2);
      bctx.fillStyle = '#c8c8c8';
      bctx.fillRect(x + off, y, 3, 3);
    }
  }

  const map = new THREE.CanvasTexture(col);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);

  const bumpMap = new THREE.CanvasTexture(bump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);

  return { map, bumpMap };
}

let _cachedMats = null;

export function createWeaponMaterials() {
  if (_cachedMats) return _cachedMats;

  const tanMaps = makeBrushedMetalMaps('#c5a87a', 'rgba(245,232,208,0.28)', 18);
  const tanDarkMaps = makeBrushedMetalMaps('#9c815a', 'rgba(235,215,180,0.22)', 14);
  const gunmetalMaps = makeBrushedMetalMaps('#3b424d', 'rgba(195,210,230,0.22)', 22);
  const steelMaps = makeBrushedMetalMaps('#636d7c', 'rgba(230,240,255,0.3)', 18);
  const railMaps = makeBrushedMetalMaps('#1f242c', 'rgba(160,175,195,0.2)', 12);
  const polyMaps = makePolymerGripMaps('#23272e');
  const oliveMaps = makeBrushedMetalMaps('#4f5748', 'rgba(190,200,175,0.22)', 14);

  _cachedMats = {
    tanCerakote: new THREE.MeshStandardMaterial({
      map: tanMaps.map,
      bumpMap: tanMaps.bumpMap,
      bumpScale: 0.004,
      roughnessMap: tanMaps.roughnessMap,
      metalness: 0.38,
      roughness: 0.48,
      envMapIntensity: 1.25
    }),
    tanDark: new THREE.MeshStandardMaterial({
      map: tanDarkMaps.map,
      bumpMap: tanDarkMaps.bumpMap,
      bumpScale: 0.004,
      metalness: 0.32,
      roughness: 0.56,
      envMapIntensity: 1.1
    }),
    gunmetal: new THREE.MeshStandardMaterial({
      map: gunmetalMaps.map,
      bumpMap: gunmetalMaps.bumpMap,
      bumpScale: 0.005,
      roughnessMap: gunmetalMaps.roughnessMap,
      metalness: 0.78,
      roughness: 0.34,
      envMapIntensity: 1.45
    }),
    steel: new THREE.MeshStandardMaterial({
      map: steelMaps.map,
      bumpMap: steelMaps.bumpMap,
      bumpScale: 0.003,
      roughnessMap: steelMaps.roughnessMap,
      metalness: 0.9,
      roughness: 0.24,
      envMapIntensity: 1.6
    }),
    darkRail: new THREE.MeshStandardMaterial({
      map: railMaps.map,
      bumpMap: railMaps.bumpMap,
      bumpScale: 0.005,
      metalness: 0.65,
      roughness: 0.42,
      envMapIntensity: 1.25
    }),
    polymer: new THREE.MeshStandardMaterial({
      map: polyMaps.map,
      bumpMap: polyMaps.bumpMap,
      bumpScale: 0.007,
      metalness: 0.14,
      roughness: 0.74,
      envMapIntensity: 0.9
    }),
    oliveChassis: new THREE.MeshStandardMaterial({
      map: oliveMaps.map,
      bumpMap: oliveMaps.bumpMap,
      bumpScale: 0.004,
      metalness: 0.28,
      roughness: 0.58,
      envMapIntensity: 1.1
    }),
    holoGlass: new THREE.MeshPhysicalMaterial({
      color: 0x3b9eff,
      metalness: 0.1,
      roughness: 0.05,
      transmission: 0.0,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      envMapIntensity: 1.8
    }),
    redDot: new THREE.MeshBasicMaterial({ color: 0xff2424 }),
    tritium: new THREE.MeshBasicMaterial({ color: 0x4dff88 }),
    brass: new THREE.MeshStandardMaterial({
      color: 0xe3b341,
      metalness: 0.92,
      roughness: 0.2,
      envMapIntensity: 1.6
    })
  };

  return _cachedMats;
}
