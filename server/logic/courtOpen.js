/** Enabled and inside its open/close window at `now` (epoch s). */
export const courtOpen = (c, now) =>
  !!c?.enabled &&
  (c.active_from == null || now >= c.active_from) &&
  (c.expires_at == null || now < c.expires_at) &&
  (c.active_until == null || now < c.active_until);
