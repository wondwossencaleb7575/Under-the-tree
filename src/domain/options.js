// Every choice a visitor can make. These lists are the single source of truth
// for validation, rendering and the database CHECK constraints (keep in sync
// with db/migrations/0001_init.sql; test/static checks this).

/** @typedef {{ value: string, label: string }} Option */

export const THEMES = /** @type {const} */ ([
  { value: 'classic', label: 'Classic Evergreen' },
  { value: 'snowy', label: 'Snow-Covered' },
  { value: 'fantasy', label: 'Fantasy Christmas' },
  { value: 'minimal', label: 'Minimalist Christmas' },
]);

export const BACKGROUNDS = /** @type {const} */ ([
  { value: 'forest', label: 'Enchanted snowy forest' },
  { value: 'cozy_room', label: 'Cozy Christmas room' },
  { value: 'village', label: 'Winter village' },
  { value: 'night_sky', label: 'Magical night sky' },
]);

export const LIGHTS = /** @type {const} */ ([
  { value: 'warm', label: 'Warm glow' },
  { value: 'multicolor', label: 'Multicolour' },
  { value: 'twinkle', label: 'Twinkling' },
  { value: 'off', label: 'No lights' },
]);

export const ORNAMENTS = /** @type {const} */ ([
  { value: 'classic', label: 'Red and gold' },
  { value: 'gold', label: 'All gold' },
  { value: 'frosted', label: 'Frosted glass' },
  { value: 'none', label: 'No ornaments' },
]);

export const TOPPERS = /** @type {const} */ ([
  { value: 'star', label: 'Golden star' },
  { value: 'angel', label: 'Angel' },
  { value: 'snowflake', label: 'Snowflake' },
  { value: 'bow', label: 'Red bow' },
]);

export const SNOW = /** @type {const} */ ([
  { value: 'gentle', label: 'Gentle snowfall' },
  { value: 'flurry', label: 'Snow flurry' },
  { value: 'none', label: 'No snow' },
]);

export const GIFT_DECOR = /** @type {const} */ ([
  { value: 'ribbons', label: 'Ribbons and bows' },
  { value: 'sparkles', label: 'Sparkling gifts' },
  { value: 'plain', label: 'Simple wrapping' },
]);

export const CATEGORIES = /** @type {const} */ ([
  { value: 'appreciation', label: 'Appreciation' },
  { value: 'memory', label: 'A Memory' },
  { value: 'wish', label: 'A Wish' },
  { value: 'thank_you', label: 'Thank You' },
  { value: 'blessing', label: 'A Blessing' },
  { value: 'just_because', label: 'Just Because' },
]);

export const SHAPES = /** @type {const} */ ([
  { value: 'square', label: 'Square' },
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'tall', label: 'Tall' },
  { value: 'round', label: 'Round' },
]);

export const COLORS = /** @type {const} */ ([
  { value: 'red', label: 'Red' },
  { value: 'green', label: 'Green' },
  { value: 'gold', label: 'Gold' },
  { value: 'silver', label: 'Silver' },
  { value: 'blue', label: 'Blue' },
  { value: 'purple', label: 'Purple' },
  { value: 'white', label: 'White' },
  { value: 'pink', label: 'Pink' },
]);

export const RIBBONS = /** @type {const} */ ([
  { value: 'classic_bow', label: 'Classic bow' },
  { value: 'satin', label: 'Satin band' },
  { value: 'curly', label: 'Curly ribbon' },
  { value: 'star_bow', label: 'Star rosette' },
]);

export const PATTERNS = /** @type {const} */ ([
  { value: 'none', label: 'Plain' },
  { value: 'stripes', label: 'Stripes' },
  { value: 'dots', label: 'Polka dots' },
  { value: 'snowflakes', label: 'Snowflakes' },
  { value: 'stars', label: 'Stars' },
]);

export const DEFAULT_TREE = Object.freeze({
  theme: 'classic',
  background: 'forest',
  lights: 'warm',
  ornaments: 'classic',
  topper: 'star',
  snow: 'gentle',
  gift_decor: 'ribbons',
});

export const DEFAULT_GIFT = Object.freeze({
  category: 'appreciation',
  shape: 'square',
  wrapping_color: 'red',
  ribbon: 'classic_bow',
  pattern: 'none',
});

/** @param {readonly Option[]} list */
export const values = (list) => list.map((o) => o.value);

/** @param {readonly Option[]} list @param {string} value */
export const labelOf = (list, value) => list.find((o) => o.value === value)?.label ?? value;

export const LIMITS = Object.freeze({
  displayName: 40,
  greeting: 160,
  message: 1000,
  senderName: 40,
});
