import { html, LitElement } from "lit";
import { formatCurrency } from "./currency.js";

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  return `${minutes} min`;
}

function getScheduleRows(tournament) {
  return tournament.blindLevels.flatMap((level) => {
    const levelRow = { kind: "level", ...level };
    if (!tournament.breakAfterLevels.includes(level.level)) return [levelRow];

    return [
      levelRow,
      {
        kind: "break",
        id: `break-${level.level}`,
        afterLevel: level.level,
        duration: tournament.breakDurationTicks,
      },
    ];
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
    this.tournament = undefined;
    this.upcoming = false;
    /** @type {number|undefined} Last level that accepts rebuys; marks those rows. */
    this.lastRebuyLevel = undefined;
  }

  getLevelRowClass(level) {
    const currentLevel = this.tournament?.level ?? 1;
    const isBreakAfterThisLevel =
      this.tournament?.onBreak && level === currentLevel;
    if (isBreakAfterThisLevel || level < currentLevel) return "past";
    if (level === currentLevel) return "current";
    return "next";
  }

  getBreakRowClass(afterLevel) {
    const currentLevel = this.tournament?.level ?? 1;
    if (this.tournament?.onBreak && currentLevel === afterLevel) {
      return "current";
    }
    if (currentLevel > afterLevel) return "past";
    return "next";
  }

  getRowClass(row) {
    if (this.upcoming) return "next";
    if (row.kind === "break") return this.getBreakRowClass(row.afterLevel);
    return this.getLevelRowClass(row.level);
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

  renderRow(row, rebuyCell) {
    if (row.kind === "break") {
      return html`
        <tr class=${this.getRowClass(row)}>
          ${rebuyCell}
          <td>Break</td>
          <td>-</td>
          <td>${formatDuration(row.duration)}</td>
        </tr>
      `;
    }

    return html`
      <tr class=${this.getRowClass(row)}>
        ${rebuyCell}
        <td>${row.level}</td>
        <td>${formatCurrency(row.small)}/${formatCurrency(row.big)}</td>
        <td>${formatDuration(this.tournament.levelDurationTicks)}</td>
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
    if (!this.tournament) return html``;

    const rows = getScheduleRows(this.tournament);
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
