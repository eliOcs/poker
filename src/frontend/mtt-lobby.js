import { configureResponsiveDrawer } from "./responsive-drawer.js";
import { dispatchNavigate } from "./dispatch-navigate.js";
import { html, LitElement } from "lit";
import { getMttPath, getTablePath } from "../shared/routes.js";
import { renderMttNavigationDrawer } from "./mtt-navigation-drawer.js";
import { getLastRebuyLevel } from "../shared/tournament.js";
import { getTournamentMeta } from "../shared/page-meta.js";
import { summarizeTournament } from "../shared/tournament-preview.js";
import {
  formatStatus,
  formatEntrantName,
  renderActions,
  renderTables,
  renderEntrantsTable,
  renderStandingsTable,
  renderSummary,
} from "./mtt-lobby-render.js";
import "./edit-label.js";
import "./tournament-levels-panel.js";

/**
 * @typedef {import('../backend/mtt.js').ManagedTournamentView} ManagedTournamentView
 * @typedef {import("../backend/game-routes.js").MttAction} MttAction
 */

class MttLobby extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      tournamentId: { type: String, attribute: "tournament-id" },
      tournament: { type: Object },
      user: { type: Object },
      actionPending: { type: Boolean, attribute: "action-pending" },
      _copied: { type: Boolean, state: true },
      _drawerOpen: { type: Boolean, state: true },
    };
  }

  constructor() {
    super();
    /** @type {string|undefined} */
    this.tournamentId = undefined;
    /** @type {ManagedTournamentView|undefined} */
    this.tournament = undefined;
    /** @type {import('../backend/game-routes.js').UserResponse|undefined} */
    this.user = undefined;
    this.actionPending = false;
    this._copied = false;
    this._drawerOpen = false;
    /** @type {MediaQueryList | undefined} */
    this._mql = undefined;
    this.toggleDrawer = configureResponsiveDrawer(this, "(min-width: 800px)");
  }

  /** @param {import('lit').PropertyValues<MttLobby>} changedProperties */
  willUpdate(changedProperties) {
    if (changedProperties.has("tournament") && this.tournament) {
      document.title = getTournamentMeta(
        summarizeTournament(this.tournament),
      ).title;
    }
  }

  openSettings() {
    this.dispatchEvent(
      new CustomEvent("open-settings", {
        bubbles: true,
      }),
    );
  }

  openSignIn() {
    this.dispatchEvent(
      new CustomEvent("open-sign-in", {
        bubbles: true,
      }),
    );
  }

  openSignUp() {
    this.dispatchEvent(
      new CustomEvent("open-sign-up", {
        bubbles: true,
      }),
    );
  }

  /**
   * @param {string} tournamentId
   * @param {MttAction} action
   */
  _dispatchMttAction(tournamentId, action) {
    if (action === "register" && !this.user?.email) {
      const url = new URL(getMttPath(tournamentId), window.location.href);
      url.searchParams.set("action", "register");
      history.replaceState(history.state, "", url);
      this.openSignUp();
      return;
    }

    this.dispatchEvent(
      new CustomEvent("mtt-action", {
        detail: { action },
        bubbles: true,
      }),
    );
  }

  _clearUrlActionParam() {
    const url = new URL(window.location.href);
    url.searchParams.delete("action");
    const nextPath = `${url.pathname}${url.search}${url.hash}`;
    history.replaceState(history.state, "", nextPath);
  }

  _maybePerformUrlAction() {
    if (!this.tournamentId || this.actionPending) return;

    const url = new URL(window.location.href);
    if (url.pathname !== getMttPath(this.tournamentId)) return;
    if (url.searchParams.get("action") !== "register") return;
    if (!this.user?.email) return;

    if (this.tournament?.currentPlayer.status === "registered") {
      this._clearUrlActionParam();
      return;
    }

    this._clearUrlActionParam();
    this._dispatchMttAction(this.tournamentId, "register");
  }

  updated() {
    this._maybePerformUrlAction();
  }

  /** @param {CustomEvent<{ value: string }>} event */
  _dispatchRename(event) {
    this.dispatchEvent(
      new CustomEvent("mtt-rename", {
        detail: { name: event.detail.value },
        bubbles: true,
      }),
    );
  }

  /** @param {string} path */
  _navigate(path) {
    dispatchNavigate(this, path);
  }

  /** @param {string} tournamentId */
  openLobby(tournamentId) {
    dispatchNavigate(this, getMttPath(tournamentId), {
      allowMttLobby: true,
    });
  }

  /**
   * @param {string} tournamentId
   * @param {string} tableId
   */
  openTable(tournamentId, tableId) {
    this._navigate(getTablePath("mtt", tableId, tournamentId));
  }

  /** @param {string} tournamentId */
  _tournamentUrl(tournamentId) {
    return `${window.location.origin}${getMttPath(tournamentId)}`;
  }

  _getCurrentTable() {
    const tableId = this.tournament?.currentPlayer.tableId;
    if (!tableId) return;
    return this.tournament?.tables.find((table) => table.tableId === tableId);
  }

  /** @param {string} tournamentId */
  async _copyLink(tournamentId) {
    await navigator.clipboard.writeText(this._tournamentUrl(tournamentId));
    this._copied = true;
    setTimeout(() => {
      this._copied = false;
    }, 2000);
  }

  /** @param {string} tournamentId */
  _share(tournamentId) {
    navigator.share({
      title: "Join my poker tournament",
      url: this._tournamentUrl(tournamentId),
    });
  }

  /**
   * @param {string} tournamentId
   * @param {ManagedTournamentView|undefined} tournament
   */
  _buildDrawerParams(tournamentId, tournament) {
    const activeTables =
      tournament?.tables.filter((table) => !table.closed) ?? [];
    return {
      activeTables,
      share:
        "share" in navigator
          ? () => {
              this._share(tournamentId);
            }
          : undefined,
    };
  }

  /** @param {ManagedTournamentView} tournament */
  _renderTitle(tournament) {
    if (!tournament.actions.canRename) return tournament.name;

    return html`<phg-edit-label
      .value=${tournament.name}
      placeholder="Tournament name"
      @value-changed=${this._dispatchRename}
    ></phg-edit-label>`;
  }

  /** @param {ManagedTournamentView} tournament */
  _renderOwner(tournament) {
    if (tournament.status === "finished") return "";
    const owner = formatEntrantName({
      playerId: tournament.owner.id,
      name: tournament.owner.name,
    });
    return html`<span>Owner: ${owner}</span>`;
  }

  /** @param {ManagedTournamentView} tournament */
  _renderOpening(tournament) {
    if (tournament.status === "registration") {
      return html`<span>Created ${formatDate(tournament.createdAt)}</span>`;
    }
    return html`<span>Started ${formatDate(tournament.startedAt)}</span>`;
  }

  render() {
    const { tournament, tournamentId } = this;
    if (tournamentId === undefined) return html``;
    const currentTable = this._getCurrentTable();
    const { activeTables, share } = this._buildDrawerParams(
      tournamentId,
      tournament,
    );
    const copyLink = () => {
      void this._copyLink(tournamentId);
    };
    /** @param {string} path */
    const onNavigate = (path) => {
      this._navigate(path);
    };
    /** @param {MttAction} action */
    const onMttAction = (action) => {
      this._dispatchMttAction(tournamentId, action);
    };

    return html`
      ${renderMttNavigationDrawer({
        open: this._drawerOpen,
        onToggle: () => {
          this.toggleDrawer();
        },
        user: this.user,
        lobbyActive: true,
        onOpenLobby: () => {
          this.openLobby(tournamentId);
        },
        tableItems: activeTables.map((table) => ({
          label: table.tableName,
          isCurrentPlayerTable: table.tableId === currentTable?.tableId,
          onOpen: () => {
            this.openTable(tournamentId, table.tableId);
          },
        })),
        onCopyLink: copyLink,
        copied: this._copied,
        onShare: share,
        onOpenSettings: () => {
          this.openSettings();
        },
        onOpenSignIn: () => {
          this.openSignIn();
        },
        onOpenSignUp: () => {
          this.openSignUp();
        },
      })}
      <main class="main">
        <div class="content">
          ${
            tournament
              ? ""
              : html`<section class="panel">
                  <div class="loading">Loading tournament lobby…</div>
                </section>`
          }
          ${
            tournament
              ? html`
                  <section class="panel">
                    <header class="header">
                      <div class="eyebrow">Multi-Table Tournament</div>
                      <div class="title-row">
                        <div>
                          <h1>${this._renderTitle(tournament)}</h1>
                          <div class="meta">
                            <span>#${tournament.id}</span>
                            ${this._renderOwner(tournament)}
                            ${this._renderOpening(tournament)}
                          </div>
                        </div>
                        <div class=${`status-pill ${tournament.status}`}>
                          ${formatStatus(tournament.status)}
                        </div>
                      </div>
                    </header>

                    ${renderSummary(tournament)}
                    ${renderActions({
                      tournament,
                      tournamentId,
                      isGuest: !this.user?.email,
                      actionPending: this.actionPending,
                      onMttAction,
                      onSignIn: () => {
                        this.openSignIn();
                      },
                      onNavigate,
                      onCopyLink: copyLink,
                      copied: this._copied,
                      onShare: share,
                    })}
                  </section>

                  ${
                    tournament.status !== "registration"
                      ? html`
                          <section class="section">
                            <div class="panel">
                              <h2>Tables</h2>
                              ${renderTables({
                                tournament,
                                tournamentId,
                                onNavigate,
                              })}
                            </div>
                          </section>
                        `
                      : ""
                  }

                  <section class="section">
                    <div class="panel">
                      <h2>
                        ${
                          tournament.status === "registration"
                            ? "Entrants"
                            : "Standings"
                        }
                      </h2>
                      ${
                        tournament.status === "registration"
                          ? renderEntrantsTable(tournament)
                          : renderStandingsTable(tournament)
                      }
                    </div>
                  </section>

                  <section class="section">
                    <div class="panel">
                      <h2>Levels</h2>
                      <phg-tournament-levels-panel
                        .tournament=${tournament}
                        ?upcoming=${tournament.status === "registration"}
                        .lastRebuyLevel=${getLastRebuyLevel(tournament)}
                      ></phg-tournament-levels-panel>
                    </div>
                  </section>
                `
              : ""
          }
        </div>
      </main>
    `;
  }
}

customElements.define("phg-mtt-lobby", MttLobby);

/** @param {string} isoDate */
function formatDate(isoDate) {
  return new Date(isoDate).toLocaleString();
}
