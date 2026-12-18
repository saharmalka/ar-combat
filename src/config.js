export const WEAPON_ORDER = ['scar', 'smg', 'pistol', 'sniper'];

export const WEAPONS = {
  scar: {
    id: 'scar',
    name: 'SCAR-L',
    shortName: 'SCAR',
    heName: 'רובה סער מדברי',
    auto: true,
    rpm: 680,
    magSize: 30,
    startReserve: 120,
    maxReserve: 240,
    dmg: 22,
    reloadTime: 1.85,
    recoilKick: 0.048,
    recoilPitch: 0.04,
    crosshairKick: 14,
    adsFov: 45,
    videoZoom: 1.25,
    adsHolo: true,
    scopeOverlay: false
  },
  smg: {
    id: 'smg',
    name: 'MP5A5',
    shortName: 'MP5',
    heName: 'תת-מקלע טקטי',
    auto: true,
    rpm: 940,
    magSize: 35,
    startReserve: 140,
    maxReserve: 280,
    dmg: 16,
    reloadTime: 1.45,
    recoilKick: 0.036,
    recoilPitch: 0.032,
    crosshairKick: 11,
    adsFov: 48,
    videoZoom: 1.18,
    adsHolo: true,
    scopeOverlay: false
  },
  pistol: {
    id: 'pistol',
    name: 'P226',
    shortName: 'P226',
    heName: 'אקדח טקטי',
    auto: false,
    rpm: 440,
    magSize: 15,
    startReserve: 60,
    maxReserve: 150,
    dmg: 28,
    reloadTime: 1.15,
    recoilKick: 0.065,
    recoilPitch: 0.088,
    crosshairKick: 17,
    adsFov: 52,
    videoZoom: 1.12,
    adsHolo: true,
    scopeOverlay: false
  },
  sniper: {
    id: 'sniper',
    name: 'M24',
    shortName: 'M24',
    heName: 'רובה צלפים',
    auto: false,
    rpm: 58,
    magSize: 5,
    startReserve: 20,
    maxReserve: 60,
    dmg: 85,
    reloadTime: 2.3,
    recoilKick: 0.14,
    recoilPitch: 0.15,
    crosshairKick: 28,
    adsFov: 26,
    videoZoom: 2.5,
    adsHolo: false,
    scopeOverlay: true
  }
};

export const SHIRT_COLORS = [
  { id: 'red', label: 'אדום', hex: '#e53935' },
  { id: 'blue', label: 'כחול', hex: '#1e88e5' },
  { id: 'green', label: 'ירוק', hex: '#43a047' },
  { id: 'yellow', label: 'צהוב', hex: '#fdd835' },
  { id: 'black', label: 'שחור', hex: '#263238' },
  { id: 'white', label: 'לבן', hex: '#eceff1' }
];

export const PICKUP_TYPES = {
  weapon_scar: { kind: 'weapon', weaponId: 'scar', label: 'SCAR-L', toast: 'אספת SCAR-L!', color: '#d4b483' },
  weapon_smg: { kind: 'weapon', weaponId: 'smg', label: 'MP5A5', toast: 'אספת MP5A5 טקטי!', color: '#78b7ff' },
  weapon_sniper: { kind: 'weapon', weaponId: 'sniper', label: 'M24 צלפים', toast: 'אספת רובה צלפים M24!', color: '#c792ea' },
  ammo: { kind: 'ammo', label: '+1 מחסנית', toast: '+1 מחסנית', color: '#ffb300' },
  shield: { kind: 'shield', label: '+50 מגן', toast: '+50 מגן', color: '#4fc3f7' },
  medkit: { kind: 'medkit', label: '+50 חיים', toast: '+50 חיים', color: '#66bb6a' }
};

export const PICKUP_HOVER_SEC = 0.35;
export const PICKUP_RESPAWN_MS = 15000;
export const MAX_HP = 100;
export const MAX_SHIELD = 50;
export const RESPAWN_SECONDS = 5;
export const BASE_FOV = 60;
