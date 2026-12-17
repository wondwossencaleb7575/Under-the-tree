// Decorative boxes for the landing page and the creation preview. They are
// fixed illustrations (clearly not anyone's gifts) and never stored.
const B = (shape, wrapping_color, ribbon, pattern) => ({ shape, wrapping_color, ribbon, pattern });

export const SAMPLE_BOXES = Object.freeze([
  B('square', 'red', 'classic_bow', 'none'),
  B('rectangle', 'gold', 'satin', 'stars'),
  B('tall', 'blue', 'curly', 'snowflakes'),
  B('round', 'white', 'star_bow', 'dots'),
  B('square', 'green', 'satin', 'stripes'),
  B('rectangle', 'purple', 'classic_bow', 'none'),
  B('square', 'silver', 'star_bow', 'snowflakes'),
  B('tall', 'pink', 'classic_bow', 'dots'),
  B('round', 'red', 'curly', 'stars'),
  B('square', 'gold', 'classic_bow', 'stripes'),
  B('rectangle', 'white', 'satin', 'none'),
  B('square', 'blue', 'star_bow', 'stars'),
]);

export const HERO_TREE = Object.freeze({
  theme: 'classic', background: 'forest', lights: 'twinkle', ornaments: 'classic', topper: 'star', snow: 'gentle', gift_decor: 'sparkles',
});
