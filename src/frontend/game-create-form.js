import { html } from "lit";
import {
  estimateTournamentDurationMinutes,
  TOURNAMENT_SPEED_PRESETS,
} from "../shared/tournament.js";
import { renderTooltip } from "./tooltip.js";

/** @typedef {NonNullable<import('zod').input<typeof import('../backend/game-requests.js').TournamentRequest>["seats"]>} TableSize */

/** @type {{ seats: TableSize, label: string }[]} */
export const TABLE_SIZES = [
  { seats: 2, label: "Heads-Up" },
  { seats: 6, label: "6-Max" },
  { seats: 9, label: "Full Ring" },
];
/** @type {TableSize} */
export const DEFAULT_TABLE_SIZE = 6;

/**
 * @param {string} intro
 * @param {import("lit").TemplateResult} content
 * @param {import("lit").TemplateResult | string} [belowForm]
 * @returns {import("lit").TemplateResult}
 */
export function renderCreatePage(intro, content, belowForm = "") {
  return html`
    <main class="main">
      <section class="panel">
        <img src="logo.webp" alt="Pluton Poker" class="logo" />
        <p>${intro}</p>
        ${content}
      </section>
      ${belowForm}
    </main>
  `;
}

/**
 * @template {{ label: string }} Preset
 * @param {object} params
 * @param {string} params.label
 * @param {readonly Preset[]} params.options
 * @param {number} params.selectedIndex
 * @param {(preset: Preset) => void} params.onChange
 * @returns {import("lit").TemplateResult}
 */
export function renderPresetSelect({
  label,
  options,
  selectedIndex,
  onChange,
}) {
  return html`
    <div class="stakes-selector">
      <span class="stakes-label">${label}</span>
      <select
        aria-label=${label}
        @change=${(/** @type {Event} */ event) => {
          const select = /** @type {HTMLSelectElement} */ (event.target);
          // The select offers only these options, indexed by value.
          onChange(/** @type {Preset} */ (options[Number(select.value)]));
        }}
      >
        ${options.map(
          (option, index) => html`
            <option value=${index} ?selected=${index === selectedIndex}>
              ${option.label}
            </option>
          `,
        )}
      </select>
    </div>
  `;
}

/** @param {import('../shared/duration.js').Minutes} minutes */
function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours === 0) return `~${remainingMinutes}m`;
  if (remainingMinutes === 0) return `~${hours}h`;
  return `~${hours}h ${remainingMinutes}m`;
}

/**
 * @param {boolean} rebuysEnabled
 * @param {string} tooltipId
 * @param {number[]} playerCounts
 */
function renderSpeedTooltip(rebuysEnabled, tooltipId, playerCounts) {
  return renderTooltip({
    id: tooltipId,
    triggerLabel: "Tournament speed details",
    content: html`
      <p>Speed controls how long each blind level lasts.</p>
      <ul>
        ${TOURNAMENT_SPEED_PRESETS.map(
          ({ label, levelDurationMinutes }) =>
            html`<li>
              <strong>${label}:</strong> ${levelDurationMinutes} minutes
            </li>`,
        )}
      </ul>
      <p>
        Estimated typical time by number of
        players${rebuysEnabled ? ", including rebuys" : ""}:
      </p>
      <table>
        <thead>
          <tr>
            <th>Players</th>
            ${TOURNAMENT_SPEED_PRESETS.map(
              ({ label }) => html`<th>${label}</th>`,
            )}
          </tr>
        </thead>
        <tbody>
          ${playerCounts.map(
            (playerCount) =>
              html`<tr>
                <th>${playerCount}</th>
                ${TOURNAMENT_SPEED_PRESETS.map(
                  ({ value }) =>
                    html`<td>
                      ${formatDuration(
                        estimateTournamentDurationMinutes(playerCount, value, {
                          rebuysEnabled,
                        }),
                      )}
                    </td>`,
                )}
              </tr>`,
          )}
        </tbody>
      </table>
      <p>Actual time varies with play${rebuysEnabled ? " and rebuys" : ""}.</p>
    `,
  });
}

/**
 * @param {object} params
 * @param {import('../shared/tournament.js').TournamentSpeed} params.selectedSpeed
 * @param {(event: Event) => void} params.onChange
 * @param {string} params.tooltipId
 * @param {boolean} [params.rebuysEnabled]
 * @param {number[]} [params.estimatePlayerCounts]
 */
export function renderTournamentSpeedSelect({
  selectedSpeed,
  onChange,
  tooltipId,
  rebuysEnabled = false,
  estimatePlayerCounts = [2, 6, 9],
}) {
  const selectedIndex = TOURNAMENT_SPEED_PRESETS.findIndex(
    ({ value }) => value === selectedSpeed,
  );
  return html`
    <div class="stakes-selector speed-selector">
      <div class="speed-label">
        <span class="stakes-label">Speed</span>
        ${renderSpeedTooltip(rebuysEnabled, tooltipId, estimatePlayerCounts)}
      </div>
      <select @change=${onChange}>
        ${TOURNAMENT_SPEED_PRESETS.map(
          (option, index) => html`
            <option value=${index} ?selected=${index === selectedIndex}>
              ${option.label}
            </option>
          `,
        )}
      </select>
    </div>
  `;
}

/**
 * @param {Event} event
 * @returns {import('../shared/tournament.js').TournamentSpeed}
 */
export function getSelectedTournamentSpeed(event) {
  const target = /** @type {HTMLSelectElement} */ (event.target);
  const preset = TOURNAMENT_SPEED_PRESETS[parseInt(target.value, 10)];
  if (!preset) {
    throw new RangeError(
      `Unsupported tournament speed option: ${target.value}`,
    );
  }
  return preset.value;
}

/**
 * @param {Event} event
 * @returns {TableSize}
 */
export function getSelectedTableSize(event) {
  const target = /** @type {HTMLSelectElement} */ (event.target);
  // The select offers only TABLE_SIZES, so its value is one of them
  return /** @type {TableSize} */ (Number(target.value));
}

/**
 * @param {object} params
 * @param {number} params.selectedTableSize
 * @param {(event: Event) => void} params.onChange
 * @returns {import("lit").TemplateResult}
 */
export function renderTableSizeSelect({ selectedTableSize, onChange }) {
  return html`
    <div class="stakes-selector">
      <span class="stakes-label">Table Size</span>
      <select @change=${onChange}>
        ${TABLE_SIZES.map(
          (size) => html`
            <option
              value=${size.seats}
              ?selected=${size.seats === selectedTableSize}
            >
              ${size.label}
            </option>
          `,
        )}
      </select>
    </div>
  `;
}

/**
 * @template {"cash" | "sitngo" | "mtt"} Kind
 * @typedef {import('../backend/game-routes.js').CreatedGameResponse<Kind>} CreatedGameResponse
 */

/**
 * @typedef {import('zod').input<typeof import('../backend/game-requests.js').CashTableRequest>} CashTableRequest
 * @typedef {import('zod').input<typeof import('../backend/game-requests.js').TournamentRequest>} TournamentRequest
 */

/**
 * @overload
 * @param {"/cash"} endpoint
 * @param {CashTableRequest} body
 * @returns {Promise<CreatedGameResponse<"cash">>}
 */
/**
 * @overload
 * @param {"/sitngo"} endpoint
 * @param {TournamentRequest} body
 * @returns {Promise<CreatedGameResponse<"sitngo">>}
 */
/**
 * @overload
 * @param {"/mtt"} endpoint
 * @param {TournamentRequest} body
 * @returns {Promise<CreatedGameResponse<"mtt">>}
 */
/**
 * @param {"/cash" | "/sitngo" | "/mtt"} endpoint
 * @param {CashTableRequest | TournamentRequest} body
 * @returns {Promise<CreatedGameResponse<"cash" | "sitngo" | "mtt">>}
 */
export async function postCreate(endpoint, body) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${response.status}`);
  return /** @type {Promise<CreatedGameResponse<"cash" | "sitngo" | "mtt">>} */ (
    response.json()
  );
}
