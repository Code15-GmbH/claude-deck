// What the wall screen shows. Pure, so the server and the tests share it.
//   auto   the wall decides: the list while a permission or question is open, the net otherwise
//   liste  what needs an answer, what finished, what is working
//   netz   hub, projects, sessions
//   tag    the day as a timeline
//   kameras  the Ring cameras live; has its own key and is not part of the wall key's round
export const WALL_VIEWS = ['auto', 'liste', 'netz', 'tag'];
export const EXTRA_VIEWS = ['kameras'];

/** The view after `view` when the wall key is pressed. */
export const nextWall = (view) => WALL_VIEWS[(WALL_VIEWS.indexOf(view) + 1) % WALL_VIEWS.length];

/**
 * The view a request asks for ({view}, {next: true}, or {toggle: 'kameras'}: that view, and back
 * to automatic when it is on); '' when it asks for none we know.
 */
export function requestedWall(current, body) {
  if (body?.next) return nextWall(current);
  if (EXTRA_VIEWS.includes(body?.toggle)) return current === body.toggle ? 'auto' : body.toggle;
  return WALL_VIEWS.includes(body?.view) || EXTRA_VIEWS.includes(body?.view) ? body.view : '';
}
