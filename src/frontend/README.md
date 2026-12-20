# Frontend

A single-page app of [Lit](https://lit.dev/) web components. It renders the
state the server sends and turns user input into intents. Poker rules never
run here (see [backend authority](../../README.md#principles)). Frontend code
covers presentation: layout, animation, formatting and input controls.

![Frontend dependency graph](../../doc/deps-frontend.svg)

## No build step

The browser loads these files as they are. `index.html` declares an import map
that resolves `lit` to files the backend serves from `node_modules`. Modules in
`src/shared` are served at `/src/shared`. Changes need only a reload: there is
no bundler, transpiler or dev server to configure, and stack traces point at
real source lines. Modern browsers handle ES modules, import maps and HTTP
compression well enough that bundling would buy little here.

## Server data

The browser trusts what this server sends and does not validate it at run time:
the server is the authority. Instead, both sides are checked against the
backend's own types. The WebSocket send helper accepts only the declared
message types, and the frontend reads messages as those same types through
JSDoc `import()`, which the browser never loads. Every message type needs a
handler, so a new one fails the type check until the frontend handles it. Only
type imports cross from `src/frontend` to `src/backend`; dependency-cruiser
rejects any other import.

HTTP responses and component properties are typed the same way.
`noImplicitAny` leaves no value untyped and the frontend declares no `any`, so
renaming or removing a field fails the check wherever the frontend reads it
through those types. Browser APIs that return `any`, such as `history.state`,
are the exception: annotate what they return where it is read. Code handles only what those types
allow: no fallbacks for fields the server always sends, and no branches for
values it never sends. Lit does not check template bindings (`.prop=${...}`)
against a component's properties, so a component's property types hold only
as far as its callers pass what they declare.

## Light DOM

Components render into the light DOM (`createRenderRoot() { return this; }`)
and are styled by ordinary global stylesheets. `app.css` imports
`base.css` (design tokens and resets) and one file per area in `styles/`.
Non-table pages share one of three layouts: a plain prose article column, a
centred create form under the logo, or framed app panels styled once in
`shell.css`. Table views (live play, hand-history replays and the preflop
trainer) use their own full-viewport layout.
Shadow DOM was used originally and removed. Its isolation protects
independently distributed components, which this app does not have, and it
cost a lot: shared CSS had to be imported into every component, parents could
not style children, native form association broke across boundaries, events
needed `composed: true`, and tests had to walk `shadowRoot`s. With one DOM
tree, CSS, forms, focus and tests behave like plain HTML.

Lit still provides reactive properties, declarative templates and lifecycle
hooks. Components follow "properties down, events up": parents pass data
through properties, and children dispatch DOM events.

Short text in centered controls goes in `<span class="pixel-label">`. The
pixel font (Press Start 2P) sits off-center vertically, and this one shared
rule corrects it. That avoids per-component nudges.

Press Start 2P is a display font: its wide, heavy letters suit headings and
controls but tire the eye in long text. Running text in articles (help,
About, release notes) uses VT323, a slimmer pixel font, at a size and line
length meant for reading. VT323 has no bold, so bold terms switch back to
Press Start 2P. Articles draw cards with the table's own `<phg-card>` and the
hand rankings panel's example hands, so a picture always matches the game.

## Application shell and state

`<phg-app>` (`app.js`, with `app-*.js` helpers) owns the application state:
the current route, the signed-in user, the WebSocket connection and the latest
game or tournament view. Pages and the table receive that state as
properties.

- **Routing.** `app-route-state.js` maps paths to pages using the route
  matchers shared with the backend (`src/shared/routes.js`).
  `app-navigation.js` routes through the Navigation API, which every
  evergreen browser ships.
- **Leaving a seat by Back or Forward asks first.** A swipe on a phone is
  easy to make by accident, so a traversal that would close the connection
  to a game the player is in is cancelled and a dialog offers to stay or
  leave. Browsers allow cancelling a traversal only after user activation
  and within the document; elsewhere the traversal goes through. Links and
  buttons that leave are deliberate and are not held.
- **App-level modals** (such as settings, sign-in, sign-up and range details)
  live in the URL as `?modal=…`. The Back button closes them naturally, and the
  avatar editor can return to the settings draft it came from.
- **WebSocket.** There is one connection per page, opened for the current game
  or tournament. Gameplay actions carry an ID that the server acknowledges.
  If the acknowledgement is missing or does not match, the app reconnects to
  resync rather than guessing at state. Leaving the table for its hand
  history or the avatar editor keeps the connection, so the player stays
  present and is told when it is their turn.
- **Toasts** stack in one top-layer container. Event messages are app state
  (`app-toasts.js`): each expires on a timer and the oldest give way when the
  stack is full. A toast that reflects ongoing state, such as "Your turn to act", is
  derived from that state on each render instead of being shown and hidden,
  so it cannot outlive what it describes.
- **Errors** in the browser are reported to the backend
  (`error-reporting.js`), which logs them.
- **Help articles** explain how the site works, for people: the app's pages
  hold no text written only for search engines. Each article is a Lit
  template in `help/`, rendered like About and Release notes; its title and
  description live in `src/shared/help-articles.js`, so the server writes
  them into the page for search engines and link previews. The help center
  loads on its first visit, so its articles never weigh on the first page.

## Table layout

`table-layout.js` is shared by live games, hand-history replays and the
preflop trainer. The table is drawn on a logical surface (portrait or
landscape), and one scale factor fits it into whatever space remains after the
navigation and controls (extending portrait height on tall viewports to fill
spare space without enlarging cards). Fixed logical coordinates make the layout predictable at any size.
The seat positions for 2, 6 and 9 players are explicit CSS Grid placements
(`styles/table-layout.css`), not computed geometry, with a separate region
reserved for the board. This replaced viewport media queries and
percentages, which shrank the table but not its fixed-size seats and cards, so
on phones the side seats overlapped the board. Grid placement alone does not
prevent that; the clearance has to be designed in logical coordinates and then
scaled as a whole. `test/ui-catalog/table-layout.test.js` asserts that
clearance across sizes, orientations and history.

- `data-seat` is the server's seat index. Actions always use it.
  `data-slot` is the visual position, rotated so the local player sits at the
  bottom.
- The action panel reserves a fixed height. Waiting, acting and reconnecting
  never resize the table, so cards and buttons do not shift under the player's
  finger.
- The table chat, with the table's log and the line to talk, shares the action
  panel's row, and its button stays above its corner to open and close it.
  Where the screen is wide enough it docks in a column of its own beside the
  actions, so neither moves as it opens or closes, open unless the player
  closed it, which the browser remembers. Elsewhere it would cover the
  actions, so it opens only when asked, closes as the player's turn starts,
  and never remembers being open. There, as on a phone, the emote and mic
  buttons, the quickest ways to talk, leave the chat for the corner across
  from its button, always at hand.

## Accidental presses

The panel changes while the player's finger is on its way: the turn opens,
someone raises, the hand ends. Two rules keep a press from landing on a
decision the player did not see.

- **Decisions keep their place.** Fold, check or call, and bet or raise each
  own a slot in the bottom row, and a pre-action sits in the slot of the
  action it stands for. The clock button goes above, where the bet
  presets and slider appear on the player's turn, so a stray press there only
  moves the amount. A slot with nothing to offer stays empty rather than
  letting its neighbours widen. Stacked slots in short landscape keep one
  height, so a label wrapping cannot move them. `test/ui-catalog/action-layout.test.js` checks
  that no waiting slot overlaps a different slot once the turn opens.
- **New buttons arm after a moment.** Each button names its intent
  (`data-intent`, such as `fold` or `call:200`). An intent that was not on
  screen in the previous render is disabled for a fraction of a server tick
  without changing its look; a press that began before it armed is dropped
  too. An unchanged intent stays live, so a pre-action Fold that becomes Fold
  is not delayed, but a call whose amount changed is. While an action awaits
  the server, all buttons are disabled the same way, instead of being replaced
  by a status message. The guard is measured in ticks so that it shrinks with
  every other timer under `TIMER_SPEED`.

## Avatars

`<phg-avatar>` draws avatars on a canvas from a configuration and sprite
layers. The avatar maker lives on its own `/avatar` page. See
[Avatars](../../doc/avatar.md).

## Tests

Component tests are in [`test/frontend`](../../test/frontend). Visual states
are covered by the [UI catalog](../../test/ui-catalog/README.md). See
[test/README.md](../../test/README.md) for which layer to use.
