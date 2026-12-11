import { html } from "lit";
import { formatCurrency } from "../shared/currency.js";
import { getHistoryPath, getTablePath } from "../shared/routes.js";
import {
  calculatePrizesFromPool,
  estimateScheduleBreakDurationMinutes,
  getTournamentSpeedPreset,
} from "../shared/tournament.js";
import { renderTooltip } from "./tooltip.js";
import { minutesBetween } from "../shared/duration.js";
import {
  renderRegisterButton,
  renderSignInButton,
} from "./registration-buttons.js";

/**
 * @typedef {import('../backend/mtt.js').ManagedTournamentView} ManagedTournamentView
 * @typedef {import('../backend/mtt.js').ManagedTournamentViewEntrant} ManagedTournamentViewEntrant
 * @typedef {import('../backend/mtt.js').EntrantStatus} EntrantStatus
 * @typedef {import('../backend/mtt.js').TournamentStatus} TournamentStatus
 */

/** @type {Record<Exclude<EntrantStatus, "registered">, string>} */
const ENTRANT_STATUS_LABELS = {
  seated: "Playing",
  eliminated: "Eliminated",
  winner: "Winner",
};

/** @param {number} n */
function ordinal(n) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? "th");
}

/** @param {import('../shared/duration.js').Seconds} seconds */
export function formatTimer(seconds) {
  const safeSeconds = Math.max(0, seconds);
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** @param {TournamentStatus} status */
export function formatStatus(status) {
  if (status === "registration") return "Registration Open";
  if (status === "running") return "Running";
  return "Finished";
}

/**
 * @param {EntrantStatus} status
 * @param {TournamentStatus} tournamentStatus
 */
export function formatEntrantStatus(status, tournamentStatus) {
  if (status === "registered") {
    return tournamentStatus === "running" ? "Waiting for table" : "Registered";
  }
  return ENTRANT_STATUS_LABELS[status];
}

/** @param {import('../backend/poker/types.js').Cents} cents */
export function formatNetWinnings(cents) {
  const prefix = cents > 0 ? "+" : "";
  return `${prefix}${formatCurrency(cents)}`;
}

/** @param {ManagedTournamentView} tournament */
export function formatPayoutTier(tournament) {
  const prizes = calculatePrizesFromPool(
    tournament.entrants.length,
    tournament.prizePool,
  );
  if (prizes.length === 0) return "\u2014";
  return prizes
    .map((p) => `${ordinal(p.position)}: ${formatCurrency(p.amount)}`)
    .join(", ");
}

/** @param {import('../shared/tournament.js').MttSpeed} speed */
function formatMttSpeed(speed) {
  return getTournamentSpeedPreset(speed).label;
}

/** @param {import('../shared/duration.js').Minutes} minutes */
function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours === 0) return `${remainingMinutes}m`;
  if (remainingMinutes === 0) return `${hours}h`;
  return `${hours}h ${remainingMinutes}m`;
}

/** @param {ManagedTournamentView} tournament */
function formatEstimatedDuration(tournament) {
  const playMinutes = tournament.durationMinutes;
  const breakMinutes = estimateScheduleBreakDurationMinutes(
    playMinutes,
    tournament.levelDurationTicks,
  );
  return `${formatMinutes(playMinutes)} play + ${formatMinutes(
    breakMinutes,
  )} breaks`;
}

/** @param {ManagedTournamentView} tournament */
function renderSpeedStat(tournament) {
  if (tournament.status === "finished") {
    return html`<article class="stat">
      <div class="label">Speed</div>
      <div class="value">${formatMttSpeed(tournament.speed)}</div>
    </article>`;
  }
  return html`<article class="stat">
    <div class="label label-with-tooltip">
      <span>Speed</span>
      ${renderTooltip({
        id: "estimated-duration-tooltip",
        triggerLabel: "Estimated duration",
        content: html`Estimated duration:
        ${formatEstimatedDuration(tournament)}.`,
      })}
    </div>
    <div class="value">${formatMttSpeed(tournament.speed)}</div>
  </article>`;
}

/**
 * The running clock, or how long a finished tournament took.
 * @param {ManagedTournamentView} tournament
 */
function renderProgressStat(tournament) {
  if (tournament.status === "running") {
    return html`<article class="stat">
      <div class="label">Clock</div>
      <div class="value">${formatLevel(tournament)}</div>
    </article>`;
  }
  if (tournament.status === "finished") {
    const duration = minutesBetween(tournament.startedAt, tournament.endedAt);
    return html`<article class="stat">
      <div class="label">Duration</div>
      <div class="value">${formatMinutes(duration)}</div>
    </article>`;
  }
  return "";
}

/** @param {ManagedTournamentView} tournament */
export function renderSummary(tournament) {
  return html`
    <section class="summary">
      <article class="stat">
        <div class="label">Buy-In</div>
        <div class="value">${formatCurrency(tournament.buyIn)}</div>
      </article>
      <article class="stat">
        <div class="label label-with-tooltip">
          <span>Rebuys</span>
          ${renderTooltip({
            id: "rebuy-period-tooltip",
            triggerLabel: "Rebuy period details",
            content: html`Rebuys are allowed through level
            ${tournament.entryPeriodLevels}.`,
          })}
        </div>
        <div class="value">${tournament.maxRebuys}</div>
      </article>
      <article class="stat">
        <div class="label">Table Size</div>
        <div class="value">${tournament.tableSize}-Max</div>
      </article>
      ${renderSpeedStat(tournament)} ${renderProgressStat(tournament)}
      <article class="stat">
        <div class="label">Players</div>
        <div class="value">${tournament.entrants.length} entrants</div>
      </article>
      <article class="stat">
        <div class="label">Payouts</div>
        <div class="value">${formatPayoutTier(tournament)}</div>
      </article>
    </section>
  `;
}

/** @param {ManagedTournamentView} tournament */
function formatLevel(tournament) {
  if (tournament.onBreak) {
    return `Break ${formatTimer(tournament.timeToNextLevel)}`;
  }
  if (tournament.pendingBreak) {
    return `Level ${tournament.level} \u2022 Break pending`;
  }
  return `Level ${tournament.level} \u2022 ${formatTimer(
    tournament.timeToNextLevel,
  )}`;
}

/**
 * @param {ManagedTournamentView} tournament
 * @param {string} tableId
 */
function getTableName(tournament, tableId) {
  // A tournament keeps its closed tables, so every assignment names one.
  const table = /** @type {ManagedTournamentView["tables"][number]} */ (
    tournament.tables.find((candidate) => candidate.tableId === tableId)
  );
  return table.tableName;
}

/** @param {{ playerId: string, name?: string }} entrant */
export function formatEntrantName(entrant) {
  return entrant.name && entrant.name !== entrant.playerId
    ? entrant.name
    : `#${entrant.playerId}`;
}

/** @param {string} playerId */
function getPlayerProfilePath(playerId) {
  return `/players/${playerId}`;
}

/** @param {ManagedTournamentViewEntrant} entrant */
function renderPlayerProfileLink(entrant) {
  const path = getPlayerProfilePath(entrant.playerId);
  return html`<a class="text-link text-link--subtle" href=${path}
    >${formatEntrantName(entrant)}</a
  >`;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView} params.tournament
 * @param {string} params.tournamentId
 * @param {(path: string) => void} params.onNavigate
 */
function renderMyTableAction({ tournament, tournamentId, onNavigate }) {
  const tableId = tournament.currentPlayer.tableId;
  if (!tableId) return "";

  const isClosed =
    tournament.tables.find((t) => t.tableId === tableId)?.closed ?? false;

  if (isClosed) {
    return html`<button
      type="button"
      class="button button--primary"
      @click=${() => {
        onNavigate(getHistoryPath(tableId));
      }}
    >
      Show My Last Table
    </button>`;
  }

  return html`<button
    type="button"
    class="button button--primary"
    @click=${() => {
      onNavigate(getTablePath("mtt", tableId, tournamentId));
    }}
  >
    Open My Table
  </button>`;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView} params.tournament
 * @param {boolean} params.actionPending
 * @param {(action: import("../backend/game-routes.js").MttAction) => void} params.onMttAction
 */
function renderRegisterAction({ tournament, actionPending, onMttAction }) {
  const isLateRegistration = tournament.status === "running";
  const registerButton = renderRegisterButton({
    label: isLateRegistration ? "Late Register" : "Register",
    disabled: actionPending,
    onRegister: () => {
      onMttAction("register");
    },
  });
  if (!isLateRegistration) return registerButton;

  return html`<div class="late-registration-control">
    ${registerButton}
    ${renderTooltip({
      id: "late-registration-tooltip",
      triggerLabel: "Late registration details",
      content: html`Late registration is allowed through level
      ${tournament.entryPeriodLevels}.`,
    })}
  </div>`;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView} params.tournament
 * @param {boolean} params.isGuest
 * @param {boolean} params.actionPending
 * @param {(action: import("../backend/game-routes.js").MttAction) => void} params.onMttAction
 * @param {() => void} params.onSignIn
 */
function renderRegistrationActions({
  tournament,
  isGuest,
  actionPending,
  onMttAction,
  onSignIn,
}) {
  const { actions } = tournament;

  return html`
    ${
      actions.canRegister
        ? renderRegisterAction({ tournament, actionPending, onMttAction })
        : ""
    }
    ${
      isGuest && tournament.status !== "finished"
        ? renderSignInButton({
            requiresRegistration: true,
            registrationOpen: actions.canRegister,
            onSignIn,
          })
        : ""
    }
    ${
      actions.canUnregister
        ? html`<button
            type="button"
            class="button button--muted"
            ?disabled=${actionPending}
            @click=${() => {
              onMttAction("unregister");
            }}
          >
            Unregister
          </button>`
        : ""
    }
  `;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView['actions']} params.actions
 * @param {boolean} params.actionPending
 * @param {(action: import("../backend/game-routes.js").MttAction) => void} params.onMttAction
 */
function renderTournamentActions({ actions, actionPending, onMttAction }) {
  if (!actions.canStart) return "";

  return html`<button
    type="button"
    class="button button--success"
    ?disabled=${actionPending}
    @click=${() => {
      onMttAction("start");
    }}
  >
    Start Tournament
  </button>`;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView} params.tournament
 * @param {string} params.tournamentId
 * @param {boolean} params.isGuest
 * @param {boolean} params.actionPending
 * @param {(action: import("../backend/game-routes.js").MttAction) => void} params.onMttAction
 * @param {() => void} params.onSignIn
 * @param {(path: string) => void} params.onNavigate
 * @param {() => void} params.onCopyLink
 * @param {boolean} params.copied
 * @param {(() => void)|undefined} params.onShare
 */
export function renderActions({
  tournament,
  tournamentId,
  isGuest,
  actionPending,
  onMttAction,
  onSignIn,
  onNavigate,
  onCopyLink,
  copied,
  onShare,
}) {
  const { actions } = tournament;

  return html`
    <div class="action-row">
      ${renderMyTableAction({ tournament, tournamentId, onNavigate })}
      ${renderRegistrationActions({
        tournament,
        isGuest,
        actionPending,
        onMttAction,
        onSignIn,
      })}
      ${renderTournamentActions({ actions, actionPending, onMttAction })}
      <button
        type="button"
        class="button button--secondary"
        @click=${onCopyLink}
      >
        ${copied ? "Copied!" : "Copy Link"}
      </button>
      ${
        onShare
          ? html`<button
              type="button"
              class="button button--secondary"
              @click=${onShare}
            >
              Share
            </button>`
          : ""
      }
    </div>
  `;
}

/**
 * @param {object} params
 * @param {ManagedTournamentView} params.tournament
 * @param {string} params.tournamentId
 * @param {(path: string) => void} params.onNavigate
 */
export function renderTables({ tournament, tournamentId, onNavigate }) {
  const currentTableId = tournament.currentPlayer.tableId;

  return html`
    <div class="tables">
      ${tournament.tables.map((table) => {
        const isCurrent = currentTableId === table.tableId;
        return html`
          <article
            class=${[
              "table-card",
              isCurrent ? "current" : "",
              table.closed ? "closed" : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <strong class="table-name">${table.tableName}</strong>
            <div class="table-meta">
              <span>Players: ${table.playerCount}</span>
              <span>Hand: #${table.handNumber}</span>
              ${table.closed ? html`<span>Closed</span>` : ""}
            </div>
            <div class="table-actions">
              ${
                table.closed
                  ? html`<button
                      type="button"
                      class="button button--secondary"
                      @click=${() => {
                        onNavigate(getHistoryPath(table.tableId));
                      }}
                    >
                      Show History
                    </button>`
                  : html`<button
                      type="button"
                      class=${`button button--${isCurrent ? "success" : "secondary"}`}
                      @click=${() => {
                        onNavigate(
                          getTablePath("mtt", table.tableId, tournamentId),
                        );
                      }}
                    >
                      ${isCurrent ? "Open My Table" : "Open Table"}
                    </button>`
              }
            </div>
          </article>
        `;
      })}
    </div>
  `;
}

/**
 * @param {ManagedTournamentView} tournament
 * @param {ManagedTournamentViewEntrant} entrant
 */
function renderEntrantCells(tournament, entrant) {
  return html`
    <td>${renderPlayerProfileLink(entrant)}</td>
    <td>${formatEntrantStatus(entrant.status, tournament.status)}</td>
    <td>${formatCurrency(entrant.stack)}</td>
    <td>
      ${entrant.tableId ? getTableName(tournament, entrant.tableId) : "\u2014"}
    </td>
    <td>${entrant.finishPosition ?? "\u2014"}</td>
  `;
}

/** @param {ManagedTournamentView} tournament */
export function renderEntrantsTable(tournament) {
  if (tournament.entrants.length === 0) {
    return html`<div class="empty">No entrants yet.</div>`;
  }

  return html`
    <div class="table-wrap entrants">
      <table>
        <thead>
          <tr>
            <th>Player</th>
          </tr>
        </thead>
        <tbody>
          ${tournament.entrants.map(
            (entrant) => html`
              <tr>
                <td>${renderPlayerProfileLink(entrant)}</td>
              </tr>
            `,
          )}
        </tbody>
      </table>
    </div>
  `;
}

/** @param {import('../backend/poker/types.js').Cents} netWinnings */
function renderNetWinningsCell(netWinnings) {
  const className =
    netWinnings > 0 ? "positive" : netWinnings < 0 ? "negative" : "";
  return html`<td class=${className}>${formatNetWinnings(netWinnings)}</td>`;
}

/** @param {Exclude<ManagedTournamentView, { status: "registration" }>} tournament */
export function renderStandingsTable(tournament) {
  return html`
    <div class="table-wrap standings">
      <table>
        <thead>
          <tr>
            <th>Player</th>
            <th>Status</th>
            <th>Stack</th>
            <th>Table</th>
            <th>Finish</th>
            <th>Net</th>
          </tr>
        </thead>
        <tbody>
          ${tournament.standings.map(
            (entrant) => html`
              <tr>
                ${renderEntrantCells(tournament, entrant)}
                ${renderNetWinningsCell(entrant.netWinnings)}
              </tr>
            `,
          )}
        </tbody>
      </table>
    </div>
  `;
}
