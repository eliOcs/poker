import { html, LitElement } from "lit";
import { formatCurrency } from "../shared/currency.js";
import { ticksToMinutes } from "../shared/duration.js";

/**
 * The schedule both the lobby's and the table's tournament views carry.
 * @typedef {Pick<import('../backend/poker/player-view.js').TournamentView,
 *   "level" | "onBreak" | "blindLevels" | "levelDurationTicks" | "breakAfterLevels" | "breakDurationTicks"
 * >} LevelSchedule
 * @typedef {{ kind: "level" } & import('../shared/tournament.js').BlindLevel} LevelRow
 * @typedef {{ kind: "break", id: string, afterLevel: number, duration: import('../shared/duration.js').Ticks }} BreakRow
 */

/** @param {import('../shared/duration.js').Ticks} duration */
function formatDuration(duration) {
  return `${Math.round(ticksToMinutes(duration))} min`;
}

/**
 * @param {LevelSchedule} tournament
 * @returns {(LevelRow | BreakRow)[]}
 */
function getScheduleRows(tournament) {
  return tournament.blindLevels.flatMap((level) => {
    /** @type {LevelRow} */
    const levelRow = { kind: "level", ...level };
    if (!tournament.breakAfterLevels.includes(level.level)) return [levelRow];

    /** @type {BreakRow} */
    const breakRow = {
      kind: "break",
      id: `break-${level.level}`,
      afterLevel: level.level,
      duration: tournament.breakDurationTicks,
    };
    return [levelRow, breakRow];
  });
}

class TournamentLevelsPanel extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      tournament: { type: Object },
      upcoming: { type: Boolean },
      lastRebuyLevel: { type: Number },
    };
  }

  constructor() {
    super();
    /** @type {LevelSchedule|undefined} */
    this.tournament = undefined;
    this.upcoming = false;
    /** @type {number|undefined} Last level that accepts rebuys; marks those rows. */
    this.lastRebuyLevel = undefined;
  }

  /**
   * @param {LevelSchedule} tournament
   * @param {number} level
   */
  getLevelRowClass(tournament, level) {
    const currentLevel = tournament.level;
    const isBreakAfterThisLevel = tournament.onBreak && level === currentLevel;
    if (isBreakAfterThisLevel || level < currentLevel) return "past";
    if (level === currentLevel) return "current";
    return "next";
  }

  /**
   * @param {LevelSchedule} tournament
   * @param {number} afterLevel
   */
  getBreakRowClass(tournament, afterLevel) {
    const currentLevel = tournament.level;
    if (tournament.onBreak && currentLevel === afterLevel) {
      return "current";
    }
    if (currentLevel > afterLevel) return "past";
    return "next";
  }

  /**
   * @param {LevelSchedule} tournament
   * @param {LevelRow | BreakRow} row
   */
  getRowClass(tournament, row) {
    if (this.upcoming) return "next";
    if (row.kind === "break") {
      return this.getBreakRowClass(tournament, row.afterLevel);
    }
    return this.getLevelRowClass(tournament, row.level);
  }

  /**
   * @param {number} rowIndex
   * @param {number} rowCount
   * @param {number} rebuyRowCount
   */
  renderRebuyCell(rowIndex, rowCount, rebuyRowCount) {
    if (rowIndex === 0) {
      return html`<td class="axis-cell rebuy-axis" rowspan=${rebuyRowCount}>
        <div class="axis">
          <span class="axis-line"></span>
          <span class="axis-label">Rebuys</span>
          <span class="axis-line"></span>
        </div>
      </td>`;
    }
    if (rowIndex === rebuyRowCount) {
      return html`<td
        class="axis-cell"
        rowspan=${rowCount - rebuyRowCount}
      ></td>`;
    }
    return "";
  }

  /**
   * @param {LevelSchedule} tournament
   * @param {LevelRow | BreakRow} row
   * @param {ReturnType<TournamentLevelsPanel["renderRebuyCell"]>} rebuyCell
   */
  renderRow(tournament, row, rebuyCell) {
    if (row.kind === "break") {
      return html`
        <tr class=${this.getRowClass(tournament, row)}>
          ${rebuyCell}
          <td>Break</td>
          <td>-</td>
          <td>${formatDuration(row.duration)}</td>
        </tr>
      `;
    }

    return html`
      <tr class=${this.getRowClass(tournament, row)}>
        ${rebuyCell}
        <td>${row.level}</td>
        <td>${formatCurrency(row.small)}/${formatCurrency(row.big)}</td>
        <td>${formatDuration(tournament.levelDurationTicks)}</td>
      </tr>
    `;
  }

  /** @param {ReturnType<typeof getScheduleRows>} rows */
  countRebuyRows(rows) {
    if (this.lastRebuyLevel === undefined) return 0;
    const lastRebuyRowIndex = rows.findIndex(
      (row) => row.kind === "level" && row.level === this.lastRebuyLevel,
    );
    return lastRebuyRowIndex === -1 ? rows.length : lastRebuyRowIndex + 1;
  }

  render() {
    const { tournament } = this;
    if (!tournament) return html``;

    const rows = getScheduleRows(tournament);
    const rebuyRowCount = this.countRebuyRows(rows);

    return html`
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              ${
                rebuyRowCount > 0
                  ? html`<th class="axis-cell" aria-hidden="true"></th>`
                  : ""
              }
              <th>Level</th>
              <th>Blinds</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((row, rowIndex) =>
              this.renderRow(
                tournament,
                row,
                rebuyRowCount > 0
                  ? this.renderRebuyCell(rowIndex, rows.length, rebuyRowCount)
                  : "",
              ),
            )}
          </tbody>
        </table>
      </div>
    `;
  }
}

customElements.define("phg-tournament-levels-panel", TournamentLevelsPanel);
