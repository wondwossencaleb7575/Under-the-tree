// The words of moderation, in one place: what people can report, why a
// moderator acted, what each report state is called, and how each audit
// action reads. The database checks the same values (migration 0004).

/** What a visitor (about a tree) or an owner (about a gift) can report. */
export const REPORT_REASONS = Object.freeze([
  { value: 'spam', label: 'Spam or a scam' },
  { value: 'harassment', label: 'Bullying or harassment' },
  { value: 'threat', label: 'Threats, violence or abuse' },
  { value: 'hate', label: 'Hate or discrimination' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'personal_info', label: "Someone's personal information, shared without their permission" },
  { value: 'impersonation', label: 'Pretending to be someone else' },
  { value: 'self_harm', label: 'Someone may be at risk of harming themselves' },
  { value: 'other', label: 'Something else' },
]);

/** Why a moderator dismissed a report or reversed an action. */
export const CLEAR_REASONS = Object.freeze([
  { value: 'no_violation', label: 'No rule was broken' },
  { value: 'resolved', label: 'The problem was resolved' },
  { value: 'mistake', label: 'The earlier action was a mistake' },
  { value: 'other', label: 'Something else (see note)' },
]);

/** Every moderation reason the database accepts. */
export const MOD_REASON_VALUES = new Set([...REPORT_REASONS, ...CLEAR_REASONS].map((r) => r.value));
export const REPORT_REASON_VALUES = new Set(REPORT_REASONS.map((r) => r.value));

/** Internal moderation note (shown to moderators only). */
export const MOD_NOTE_MAX = 300;

export const STATUS_LABELS = Object.freeze({
  open: 'Pending',
  reviewing: 'Under review',
  actioned: 'Action taken',
  dismissed: 'Dismissed',
});

export const ACTION_LABELS = Object.freeze({
  admin_created: 'Moderator created',
  admin_disabled: 'Moderator disabled',
  login: 'Signed in',
  login_failed: 'Failed sign-in',
  logout: 'Signed out',
  view_reported_gift: 'Read a reported gift',
  tree_suspended: 'Hid a tree',
  tree_unsuspended: 'Made a tree visible again',
  tree_deleted: 'Deleted a tree',
  tree_reports_dismissed: 'Dismissed tree reports',
  tree_reports_reviewing: 'Started reviewing tree reports',
  gift_removed: 'Removed a gift',
  gift_restored: 'Restored a gift',
  gift_report_dismissed: 'Dismissed a gift report',
  gift_report_reviewing: 'Started reviewing a gift report',
  tree_gifts_paused: 'Paused new gifts to a tree',
  tree_gifts_resumed: 'Resumed new gifts to a tree',
  maintenance_on: 'Turned maintenance mode on',
  maintenance_off: 'Turned maintenance mode off',
});

/** @param {string|null|undefined} v */
export const reasonLabel = (v) => [...REPORT_REASONS, ...CLEAR_REASONS].find((r) => r.value === v)?.label ?? (v || '');
/** @param {string} s */
export const statusLabel = (s) => /** @type {Record<string, string>} */ (STATUS_LABELS)[s] ?? s;
/** @param {string} a */
export const actionLabel = (a) => /** @type {Record<string, string>} */ (ACTION_LABELS)[a] ?? a;
