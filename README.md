# claude-deck

[![CI](https://github.com/Code15-GmbH/claude-deck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Code15-GmbH/claude-deck/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/Code15-GmbH/claude-deck/graph/badge.svg?branch=main)](https://codecov.io/gh/Code15-GmbH/claude-deck)

Every Claude Code session at a glance, and one press to get to the one that needs you.

Claude Code hooks report each session to a small local server. Two views read it: a **Stream Deck plugin** that puts every session on a key (red waits for a permission, blue is working, green is finished and stays green until you press it) and jumps to its iTerm2 tab on press, and a **browser dashboard** for a tablet or wall screen. Works across all Claude profiles, projects, monitors and macOS Spaces.

Design canvas of the deck layout: https://claude.ai/artifact/D5U39p6TPacMKAtRztTwTT

```
Claude Code session (any profile)         claude-deck server (localhost:4777)        Views
  hooks: SessionStart, UserPromptSubmit,   state of every session               -->  Stream Deck plugin (keys as SVG, press = jump)
         Stop, Notification, SessionEnd    iTerm2 window/tab/desktop lookup     -->  browser dashboard (tablet, Raspberry Pi)
  hook/claude-deck-hook.sh (~0.1 s)        AppleScript focus on request
```

Nothing leaves the machine: hooks post to `127.0.0.1`, the dashboard is served in your LAN with a key.

## What is in the repo

| Path | Purpose |
|---|---|
| `server/` | zero-dependency Node server: receives hook events, keeps `~/.claude-deck/state.json`, reads the session transcripts (current tool, context size, subagents, token use), the checkout (`git`, `gh`) and a history of the day, locates iTerm2 sessions (AppleScript plus a small Swift helper for Mission Control desktops), focuses a session on request |
| `hook/` | the Claude Code hook: reads the event from stdin, adds profile, pid and terminal ids, posts it to the server, never blocks Claude |
| `scripts/install-hooks.mjs` | adds or removes the hook in every Claude profile's `settings.json` |
| `plugin/` | the Stream Deck plugin (`de.code15.claude-sessions`): sources, manifest, icons, profile generator |
| `web/` | the React dashboard |
| `test/` | unit tests (Vitest) for the server, hook, installer, Stream Deck plugin, icon/profile generators and dashboard helpers |

## Requirements

- for the Ring cameras: `ffmpeg` (`brew install ffmpeg`) and a Ring account
- macOS with iTerm2 (jumping to a session works for iTerm2 and for Herdr, which shows the session's space, tab and pane; other terminals only get their app activated)
- Node.js 24 or newer (the Stream Deck plugin itself runs on the Node 20 runtime bundled with the Stream Deck app)
- For the Stream Deck part: Stream Deck app 7.1 or newer and `npm install -g @elgato/cli`
- Optional: `swiftc` (Xcode command line tools) for desktop names such as "Desktop 5 · Display 2"

## Setup

```sh
npm install
npm run hooks:check        # dry run: shows which settings.json files would change
npm run hooks:install      # writes the hook into every profile (backup next to each file)
npm run web:build          # builds the dashboard
npm start                  # starts the server and prints the dashboard links with key
```

The first start creates `~/.claude-deck/config.json` (mode 600) with the port, an `ingestToken` for the hooks and a `viewToken` for the dashboard link. Profiles are `~/.claude` plus every `~/.claude-profiles/<name>`; existing hooks from other tools stay untouched. New hooks apply to newly started Claude sessions.

When the server runs as a LaunchAgent, macOS asks once whether `node` may control iTerm2. `scripts/de.code15.claude-deck.plist` is a template for that; the install command is in the file.

## Stream Deck

```sh
npm run plugin:build       # generates icons and bundles the plugin
streamdeck dev             # once: developer mode of the Stream Deck app, needed for linked plugins
npm run plugin:link        # symlinks plugin/de.code15.claude-sessions.sdPlugin into the Stream Deck app
npm run plugin:restart     # starts the plugin (also after every build)
```

The Stream Deck app now lists a category **Claude Sessions** with seven actions. Drag them onto keys by hand or import the ready-made layout for a Stream Deck MK.2 (5 × 3):

```sh
npm run plugin:profile     # writes plugin/dist/Claude Sessions.streamDeckProfile
open "plugin/dist/Claude Sessions.streamDeckProfile"
```

Then select the profile "Claude Sessions" in the Stream Deck app. For another device pass its model, for example `node plugin/scripts/make-profile.mjs 20GAT9901` for the XL.

| Key | Shows | On press |
|---|---|---|
| **Session** (place as many as you like; hold a red key for 0.6 s to allow its permission prompt, see [Answering permission prompts](#answering-permission-prompts)) | Status, project name, profile badge, time since the last event. Session keys fill in reading order: red (permission), blue (working), green (finished), grey (idle). Within a colour the oldest comes first, so new sessions append at the end and the leftmost green key is the one that has waited longest. | Jumps to the session. A green key is checked off by the press and turns grey; hold it for 0.6 s to check it off without jumping. |
| **Next** | How many sessions wait for you, in the colour of the next target (red while a permission is open, green while finished sessions wait) | Jumps to the oldest permission prompt, else the oldest finished session |
| **Overview** | Counters per status | Opens the dashboard in the browser |
| **Profile filter** | Current profile or "alle" | Cycles through the profiles |
| **Page** | Page x/y, how many sessions are visible | Pages forward when more sessions run than session keys exist. The last session slot then shows "+N weitere" and pages as well. |
| **Alarm** | on/off | Plays a sound as soon as a session newly waits for a permission |
| **Wand** (not in the ready-made layout: drag it onto a key) | Which view the wall screen shows | Shows the next view on the wall: Automatik, Liste, Netz, Tag. Hold for 0.6 s to go back to Automatik. See [Wall screen](#wall-screen). |

Session keys need no settings; their position on the deck defines the order. Profile filter and alarm are remembered.

| Key state | Look | Meaning |
|---|---|---|
| Freigabe | solid red | Claude asks for a permission; stays red until you answer in the terminal |
| Arbeitet | solid blue | Claude is working |
| Fertig | solid green | turn finished; stays green until you press the key, like a checklist |
| Bereit | dark, grey edge, check icon | idle, or finished and checked off |
| Verwaist | dark, warning icon | the iTerm2 tab is gone but the claude process still runs |
| Frei | dashed border | no session for this slot |
| +N weitere | count and one dot per hidden session | more sessions than slots; grey keys are the first to go there, a green dot means paging is worth it |
| Offline | red edge | the server is not reachable |

Key labels and the dashboard are in German for now.

### macOS settings for the jump

- On the first press macOS asks whether `node` (the server) may control iTerm2. Allow it.
- To make the jump switch desktops as well, enable System Settings → Desktop & Dock → "When switching to an application, switch to a Space with open windows for the application".

## Dashboard

Open `http://<mac>.local:4777/?key=<viewToken>` on a tablet (`npm run urls` prints the links). The device remembers the key. The switch in the top bar changes between three views, and **Wand** opens the [wall screen](#wall-screen):

- **Board**: what needs you on the left, what is working on the right, the rest below. A working strip says what the session is on ("Shell: Run tests"), a permission strip says which call waits.
- **Netz**: the hub in the middle, one node per project, each open session on its project, its running subagents in a column beside it, each with its task. A session whose own turn is over while subagents it started still run in the background stays "working" ("wartet auf 2 Helfer") and only counts as finished once they have reported back. Sessions in a worktree or a subfolder hang on their repository. A click on a session shows task, result, current tool, subagents, context size and checkout, and can jump to its terminal. Mouse wheel or pinch zooms towards the pointer, dragging moves the net, the percentage at the top right goes back to 100 %.
- **Tag**: the day as a timeline per session, how long agents worked, how long permissions and questions waited for you, and the token use per profile (last 5 hours, today) and per project. The timeline starts when the server first ran with this feature; the token count is the Mac's own sum (input, cache writes, output), not the share of a subscription limit.

What the colours mean, in every view:

| State | Colour | Meaning |
|---|---|---|
| Freigabe | red | a permission prompt is open |
| Frage | pink | the turn is finished and its answer ends with a question to you |
| Arbeitet | blue | working; grey and "still seit …" when the transcript has been silent for more than 10 minutes |
| Fertig | green | finished, not picked up yet |
| Bereit | grey | idle, checked off, or stopped with Esc |

A permission or question that stays open gets louder: after 2, 10 and 30 minutes the node grows and pulses faster, and with sound on it chimes again every 5 minutes. A session shows "Kontext 85 %" from 80 % on, and the pull request of its branch with the state of its checks.

URL options:

| Option | Effect |
|---|---|
| `view=board\|netz\|tag` | opens that view |
| `view=wand` | the wall screen, see below; `wall=liste\|netz\|tag` pins this device to one of its views, `clear=30` sets the minutes until a finished session leaves it (0 = never) |
| `rotate=30` | changes the view every 30 s; `views=board,netz,tag` picks which (default `board,netz`). Not used by `view=wand`, which switches by itself |
| `night=22-7` | wall screen: dims between 22 and 7 o'clock, unless a permission or question is open |
| `minimal=1` | hides prompts, results and commands |
| `sound=1` | chimes on finished and permission |
| `still=1` | disables animations |
| `control=<controlToken>` | shows Erlauben/Ablehnen, see below |

### Wall screen

`view=wand` is one fixed screen for a monitor you read from a distance and do not touch. Nothing scrolls and nothing rotates by the clock:

- **Bar**: one slim line, dark while nothing waits, pink while a question is open, red while a permission is open, with the counts and how long the oldest has waited. It also says when the connection to the Mac is gone.
- **Liste**: three lanes of equal width. "Braucht dich" shows the command or the question in its own words, "In Arbeit" what each session is on, both with the task; "Fertig und ruhig" one line per session. A lane that overflows names the rest in one line.
- **Netz**: the network view with larger labels. With more than nine sessions the idle ones keep only their number.
- **Footer**: tokens of the last five hours per profile, warnings (red or running checks, context from 80 %, sessions that went silent), and which view is on.

The number on every session is its key on the Stream Deck, counted in reading order with the profile filter on "alle" and on the first page. A session that finished without a question leaves the wall by itself after 30 minutes; on the board and on the Stream Deck it stays until you check it off.

The server knows which view the wall shows, and every wall screen follows. **Automatik** shows the list while a permission or question is open and the net otherwise. The Stream Deck key **Wand** or a call switches it:

```sh
curl -X POST "http://localhost:4777/api/wall?key=<viewToken>" -d '{"next":true}'       # next view
curl -X POST "http://localhost:4777/api/wall?key=<viewToken>" -d '{"view":"auto"}'     # auto, liste, netz or tag
```

Put such a call on a keyboard shortcut to switch the wall from the Mac. A wall screen also reloads itself when the dashboard was rebuilt.

For a Raspberry Pi wall screen (Raspberry Pi OS with desktop), run this on the Pi as the desktop user. The server hands the script out itself; it installs Chromium if needed, opens the link full screen at every login, waits until the Mac answers, turns on autologin and turns off screen blanking:

```sh
curl -fsSL http://<mac>.local:4777/pi-kiosk.sh | bash -s -- "http://<mac>.local:4777/?key=<viewToken>&view=wand&night=22-7"
sudo reboot
```

The script is `web/public/pi-kiosk.sh`; run it again with another link to change what the screen shows.

The first access from another device may trigger the macOS firewall prompt for `node`.

### Session names

A session is called what its tab is called in iTerm2 or Herdr (Claude Code names the tab after the conversation). The dashboard and the Stream Deck keys show that name, with the project small above it on a key; a session without a named tab shows its project.

### Ring cameras

`npm run ring:login` asks once for the Ring account (email, password, 2FA code) and keeps a token in `~/.claude-deck/ring.json`. The bridge (`npm run ring`, or the LaunchAgent in `scripts/de.code15.claude-deck-ring.plist`) then tells the deck server which cameras there are and when the doorbell rings or something moves:

- the wall opens the live picture by itself: large for 90 seconds when the doorbell rings, in a corner for 45 seconds on motion. A tap closes it.
- the wall view `kameras` shows every camera live. The Stream Deck key "Kameras" switches it on, a second press goes back to automatic (`POST /api/wall {toggle: "kameras"}`).

The bridge uses [ring-client-api](https://github.com/dgreif/ring), an unofficial client of Ring's private interface: an update on Ring's side can break it. Pictures go through the deck server (`/api/ring/stream/<id>`, `/api/ring/snapshot/<id>`, with the view key); the bridge itself only listens on 127.0.0.1 (`ringPort`, default 4778). Ring ends a live call after some minutes, the picture then starts again.

## Answering permission prompts

Off by default. With `"allowAnswers": true` in `~/.claude-deck/config.json` (then restart the server) a permission prompt can be answered without going to the terminal:

- Stream Deck: hold the red key for 0.6 s to allow. A tap still jumps to the session.
- Dashboard: open it once with `&control=<controlToken>` (the token is in the config file and is never part of the links the server prints). Permission strips and the session panel then show **Erlauben** and **Ablehnen**.

The server types the answer into the session's iTerm2 tab ("1" for yes, Escape for no). It only does so for a permission prompt whose pending tool call it found in the transcript, and never for plan approvals or questions with their own choices. Anyone who has both tokens can approve commands on this Mac: give the control token only to devices you would hand your keyboard to.

## Server API

All calls except `/api/event` take the view token as `?key=` or as a bearer token.

| Call | Purpose |
|---|---|
| `POST /api/event` (bearer `ingestToken`) | hook events |
| `GET /api/state` | current board as JSON, with `wall` (the wall's view), `order` (session ids in Stream Deck key order) and `build` |
| `GET /api/stream` | Server-Sent Events, full state on every change |
| `POST /api/ack` `{id, acked}` | mark a finished or waiting session as seen, or put it back |
| `POST /api/focus` `{id}` | bring the session's terminal to the front, answers `{ok, reason}` |
| `POST /api/wall` `{view}` or `{next: true}` | set what the wall screen shows: `auto`, `liste`, `netz`, `tag`, or the next of these; answers `{ok, view}` |
| `GET /api/history?from=<ms>` | state changes since then, plus the state each session was in at that time |
| `POST /api/answer?control=<controlToken>` `{id, answer}` | answer a permission prompt with `allow` or `deny`; 403 unless `allowAnswers` is on |
| `GET /api/health` | `{ok: true}` |

Session status: `idle`, `working`, `waiting` (permission prompt), `done`, `ended`. Ended sessions disappear after 12 hours, silent ones after 3 days. A session whose claude process is gone counts as ended; a waiting session whose transcript moves on goes back to working; a working session whose transcript ends with an interrupt goes back to idle.

Beside the hook events the server reads each session's transcript every 10 seconds (the tool it is on, context size, whether the last answer ends with a question, subagents: one counts as running until its `.meta.json` is marked finished), asks `git` for the checkout and `gh` for the pull request of the branch (cached for two minutes, skipped when `gh` is missing), and appends every state change to `~/.claude-deck/history.jsonl` (kept for 14 days). The transcript format is not a documented interface of Claude Code: after an update of Claude Code these extras may go missing, the hook-based states keep working.

Environment: `CLAUDE_DECK_HOME` (data folder, default `~/.claude-deck`), `CLAUDE_DECK_PORT`, `CLAUDE_DECK_HOST`; for the hook `CLAUDE_DECK_URL` and `CLAUDE_DECK_TOKEN` to post to another server, `CLAUDE_DECK_DRY_RUN=1` to print the event instead.

## Development

```sh
npm test                 # unit tests (Vitest)
npm run test:coverage    # unit tests with coverage report in coverage/
npm run simulate         # plays five fake sessions against the running server (--fast, --end)
npm run web:dev          # dashboard with hot reload, proxies /api to the running server
npm run plugin:watch     # rebuilds the plugin on change and restarts it
npm run plugin:validate  # checks the plugin manifest
```

CI (`.github/workflows/ci.yml`) builds the dashboard and the plugin and runs the tests with coverage on Node 24 for every push to `main` and every pull request; the coverage goes to Codecov. The suite fails when coverage drops below 90 %.

Plugin logs: `plugin/de.code15.claude-sessions.sdPlugin/logs/`. Server log when run as LaunchAgent: `~/.claude-deck/server.log`.

## Limitations

- Desktop detection uses the private SkyLight API (the same one yabai reads from). It may stop working after a macOS update; everything else keeps working, only the desktop name is missing.
- When the iTerm2 window sits on another desktop, the jump depends on the macOS setting above. Occasionally macOS lands in the right Space only on the second press.
- How much of a subscription limit is used cannot be read locally; the day view shows the Mac's own token count instead.
- The context percentage needs the window size, which only the Stop hook of newer Claude Code versions reports. Until then it is shown only for sessions above 200k tokens (which must be 1M windows).

## License

MIT, see `LICENSE`.
