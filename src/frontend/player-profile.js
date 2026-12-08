import { dispatchNavigate } from "./dispatch-navigate.js";
import { html, LitElement } from "lit";
import { formatCurrency } from "./currency.js";
import { formatPlayerLabel } from "./player-label.js";
import { getHistoryPath, getMttPath } from "../shared/routes.js";
import "./avatar.js";

/**
 * @typedef {import('../backend/player-profile.js').PlayerProfile} Profile
 * @typedef {import('../backend/player-profile.js').RecentGame} RecentGame
 */

/** @type {Record<RecentGame["gameType"], string>} */
const GAME_TYPE_LABELS = {
  cash: "Cash",
  sitngo: "Sit n Go",
  mtt: "Tournament",
};

class PlayerProfile extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      profile: { type: Object },
    };
  }

  constructor() {
    super();
    /** @type {Profile|undefined} */
    this.profile = undefined;
  }

  /** @param {RecentGame} game */
  navigateToGame(game) {
    if (game.gameType === "mtt" && game.tournamentId) {
      dispatchNavigate(this, getMttPath(game.tournamentId));
      return;
    }

    dispatchNavigate(this, getHistoryPath(game.tableId, game.lastHandNumber));
  }

  render() {
    const { profile } = this;
    if (!profile) {
      return html`
        <div class="main">
          <div class="content"></div>
        </div>
      `;
    }

    return html`
      <div class="main">
        <div class="content">
          <section class="panel">
            <div class="eyebrow">Player Profile</div>
            <div class="header">
              <div class="profile-overview">
                <phg-avatar
                  .playerId=${profile.id}
                  .revision=${profile.avatarRevision}
                  .label=${`${formatPlayerLabel(
                    profile.name,
                    profile.id,
                  )} avatar`}
                ></phg-avatar>
                <div class="identity">
                  <h1>${formatPlayerLabel(profile.name, profile.id)}</h1>
                  <div class="player-id">Player ID: ${profile.id}</div>
                  <div class="meta">Joined ${formatDate(profile.joinedAt)}</div>
                </div>
              </div>
              <div class=${`status ${profile.online ? "" : "offline"}`}>
                ${
                  profile.online
                    ? "Playing"
                    : `Last played ${formatRelativeDate(profile.lastSeenAt)}`
                }
              </div>
            </div>
            <div class="summary">
              <article class="stat">
                <div class="label">Total Net Winnings</div>
                <div
                  class=${`value ${getResultClass(profile.totalNetWinnings)}`}
                >
                  ${formatSignedCurrency(profile.totalNetWinnings)}
                </div>
              </article>
              <article class="stat">
                <div class="label">Total Hands</div>
                <div class="value">${formatNumber(profile.totalHands)}</div>
              </article>
              <article class="stat">
                <div class="label">Games Played</div>
                <div class="value">
                  ${formatNumber(profile.recentGames.length)}
                </div>
              </article>
            </div>
          </section>
          <section class="section">
            <div class="panel">
              <h2>Recent Games</h2>
              ${this.renderRecentGames(profile.recentGames)}
            </div>
          </section>
        </div>
      </div>
    `;
  }

  /** @param {RecentGame[]} games */
  renderRecentGames(games) {
    if (games.length === 0) {
      return html`<div class="empty">No games recorded yet.</div>`;
    }

    return html`
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col">Net Winnings</th>
              <th scope="col">Hands Played</th>
              <th scope="col">Last Hand</th>
            </tr>
          </thead>
          <tbody>
            ${games.map(
              (game) => html`
                <tr
                  tabindex="0"
                  @click=${() => {
                    this.navigateToGame(game);
                  }}
                  @keydown=${(/** @type {KeyboardEvent} */ event) => {
                    handleRowKeydown(event, () => {
                      this.navigateToGame(game);
                    });
                  }}
                >
                  <td class="game-type">${GAME_TYPE_LABELS[game.gameType]}</td>
                  <td class=${`value ${getResultClass(game.netWinnings)}`}>
                    ${formatSignedCurrency(game.netWinnings)}
                  </td>
                  <td>${formatNumber(game.handsPlayed)}</td>
                  <td>${formatDateTime(game.lastPlayedAt)}</td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    `;
  }
}

/**
 * @param {number} amount
 * @returns {string}
 */
function formatSignedCurrency(amount) {
  if (amount === 0) return formatCurrency(0);
  return `${amount > 0 ? "+" : "-"}${formatCurrency(Math.abs(amount))}`;
}

/**
 * @param {number} value
 * @returns {string}
 */
function getResultClass(value) {
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "";
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatNumber(value) {
  return new Intl.NumberFormat("en-US").format(value);
}

/**
 * @param {string} value
 * @returns {string}
 */
function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

/**
 * @param {string} value
 * @returns {string}
 */
function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/**
 * @param {string|undefined} value
 * @returns {string}
 */
function formatRelativeDate(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";

  const diffMs = date.getTime() - Date.now();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  const month = 30 * day;
  const year = 365 * day;

  /** @type {[Intl.RelativeTimeFormatUnit, number][]} */
  const units = [
    ["year", year],
    ["month", month],
    ["week", week],
    ["day", day],
    ["hour", hour],
    ["minute", minute],
  ];
  const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

  for (const [unit, size] of units) {
    if (Math.abs(diffMs) >= size || unit === "minute") {
      return formatter.format(Math.round(diffMs / size), unit);
    }
  }

  return "just now";
}

/**
 * @param {KeyboardEvent} event
 * @param {() => void} callback
 */
function handleRowKeydown(event, callback) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  callback();
}

customElements.define("phg-player-profile", PlayerProfile);
