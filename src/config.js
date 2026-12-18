export const WEAPON_ORDER = ['m4', 'pistol', 'sniper'];

export const WEAPONS = {
  m4: {
    id: 'm4',
    name: 'M4A1',
    heName: 'רובה סער',
    auto: true,
    rpm: 750,
    magSize: 30,
    startReserve: 120,
    maxReserve: 240,
    dmg: 22,
    reloadTime: 1.85,
    recoilKick: 0.052,
    recoilPitch: 0.044,
    crosshairKick: 14,
    adsFov: 50,
    videoZoom: 1.15,
    scopeOverlay: false
  },
  pistol: {
    id: 'pistol',
    name: 'Glock 19',
    heName: 'אקדח',
    auto: false,
    rpm: 440,
    magSize: 15,
    startReserve: 60,
    maxReserve: 150,
    dmg: 28,
    reloadTime: 1.2,
    recoilKick: 0.068,
    recoilPitch: 0.095,
    crosshairKick: 18,
    adsFov: 55,
    videoZoom: 1.1,
    scopeOverlay: false
  },
  sniper: {
    id: 'sniper',
    name: 'M24',
    heName: 'רובה צלפים',
    auto: false,
    rpm: 58,
    magSize: 5,
    startReserve: 20,
    maxReserve: 60,
    dmg: 85,
    reloadTime: 2.35,
    recoilKick: 0.145,
    recoilPitch: 0.155,
    crosshairKick: 28,
    adsFov: 26,
    videoZoom: 2.5,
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

export const QR_BONUSES = {
  'ARCOMBAT:AMMO': {
    code: 'ARCOMBAT:AMMO',
    title: 'תחמושת',
    desc: '+60 כדורים לרזרבה לכל הנשקים',
    toast: '+60 תחמושת לכל הנשקים!',
    color: '#ffb300',
    icon: 'ammo'
  },
  'ARCOMBAT:HEALTH': {
    code: 'ARCOMBAT:HEALTH',
    title: 'ערכת עזרה ראשונה',
    desc: '+50 נקודות חיים',
    toast: '+50 חיים!',
    color: '#43a047',
    icon: 'health'
  },
  'ARCOMBAT:SHIELD': {
    code: 'ARCOMBAT:SHIELD',
    title: 'מגן טקטי',
    desc: '+50 נקודות מגן',
    toast: '+50 מגן טקטי!',
    color: '#29b6f6',
    icon: 'shield'
  },
  'ARCOMBAT:SNIPER': {
    code: 'ARCOMBAT:SNIPER',
    title: 'תחמושת צלפים + בוסט',
    desc: 'מחסנית M24 מלאה + בוסט נזק ×1.5 ל-15 שניות',
    toast: 'מחסנית צלפים מלאה + בוסט נזק 15 שנ׳!',
    color: '#ab47bc',
    icon: 'sniper'
  }
};

export const QR_COOLDOWN_MS = 30000;
export const MAX_HP = 100;
export const MAX_SHIELD = 50;
export const RESPAWN_SECONDS = 5;
export const BASE_FOV = 62;
