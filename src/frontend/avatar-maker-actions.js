import { html } from "lit";

/** @typedef {import('./avatar-maker.js').AvatarMaker} AvatarMaker */

/** @param {AvatarMaker} maker */
export function renderAvatarMakerActions(maker) {
  return html`
    <div class="avatar-maker__page-actions">
      <button
        class="button button--secondary avatar-maker__randomize"
        type="button"
        @click=${() => {
          maker.randomize();
        }}
      >
        Randomize
      </button>
      <div class="avatar-maker__confirmation-actions">
        <button
          class="button button--muted"
          type="button"
          @click=${() => {
            dispatchAvatarCancel(maker);
          }}
        >
          Cancel
        </button>
        <button
          class="button button--action"
          type="button"
          @click=${() => {
            maker.dispatchEvent(
              new CustomEvent("avatar-done", {
                detail: { avatar: structuredClone(maker.avatar) },
                bubbles: true,
              }),
            );
          }}
        >
          Done
        </button>
      </div>
    </div>
  `;
}

/** @param {AvatarMaker} maker */
export function renderAvatarMakerLoading(maker) {
  return html`<main class="main">
    <div class="content">
      ${
        maker.assetsError
          ? html`<p role="alert">Unable to load avatar styles.</p>
              <button
                class="button button--action"
                type="button"
                @click=${() => {
                  maker.assetsReady = maker.loadAssets();
                }}
              >
                Retry
              </button>`
          : html`<p role="status">Loading avatar styles…</p>`
      }
      <button
        class="button button--muted"
        type="button"
        @click=${() => {
          dispatchAvatarCancel(maker);
        }}
      >
        Cancel
      </button>
    </div>
  </main>`;
}

/** @param {AvatarMaker} maker */
function dispatchAvatarCancel(maker) {
  maker.dispatchEvent(new CustomEvent("avatar-cancel", { bubbles: true }));
}
