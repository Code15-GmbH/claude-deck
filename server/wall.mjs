// What the wall screen shows. Pure, so the server and the tests share it.
//   auto   the wall decides: the list while a permission or question is open, the net otherwise
//   liste  what needs an answer, what finished, what is working
//   netz   hub, projects, sessions
//   tag    the day as a timeline
export const WALL_VIEWS = ['auto', 'liste', 'netz', 'tag'];

/** The view after `view` when the wall key is pressed. */
export const nextWall = (view) => WALL_VIEWS[(WALL_VIEWS.indexOf(view) + 1) % WALL_VIEWS.length];

/** The view a request asks for ({view} or {next: true}); '' when it asks for none we know. */
export function requestedWall(current, body) {
  if (body?.next) return nextWall(current);
  return WALL_VIEWS.includes(body?.view) ? body.view : '';
}
