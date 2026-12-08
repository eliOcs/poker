import { html } from "lit";
import { ICONS } from "./icons.js";

/**
 * @typedef {import('./history.js').History} History
 * @typedef {import('./history.js').LoadedHistory} LoadedHistory
 * @typedef {import('../backend/poker/hand-history/replay.js').ReplayStep} ReplayStep
 * @typedef {import('../backend/poker/hand-history/replay.js').ReplayStreet} ReplayStreet
 */

/** @param {History} history */
function stopPlaybackTimer(history) {
  clearTimeout(history.replayTimer);
  history.replayTimer = undefined;
}

/** @param {History} history */
export function stopPlayback(history) {
  stopPlaybackTimer(history);
  history.isPlaying = false;
}

/** @param {import('./history.js').ReplayingHistory} history */
export function resetReplay(history) {
  stopPlayback(history);
  history.replayIndex = history.replay.steps.length - 1;
}

/** @param {LoadedHistory} history */
function scheduleReplayAdvance(history) {
  stopPlaybackTimer(history);
  history.replayTimer = setTimeout(() => {
    advancePlayback(history);
  }, 1000);
}

/** @param {LoadedHistory} history */
export function advancePlayback(history) {
  const lastIndex = history.replay.steps.length - 1;
  if (!history.isPlaying || history.replayIndex >= lastIndex) {
    stopPlayback(history);
    return;
  }

  history.replayIndex += 1;
  if (history.replayIndex >= lastIndex) {
    stopPlayback(history);
    return;
  }
  scheduleReplayAdvance(history);
}

/** @param {LoadedHistory} history */
export function togglePlayback(history) {
  if (history.isPlaying) {
    stopPlayback(history);
    return;
  }

  const stepCount = history.replay.steps.length;
  if (history.replayIndex >= stepCount - 1) history.replayIndex = 0;
  history.isPlaying = true;
  scheduleReplayAdvance(history);
}

/**
 * @param {LoadedHistory} history
 * @param {-1 | 1} direction
 */
export function stepReplay(history, direction) {
  const lastIndex = history.replay.steps.length - 1;
  stopPlayback(history);
  history.replayIndex = Math.max(
    0,
    Math.min(lastIndex, history.replayIndex + direction),
  );
}

/** @param {LoadedHistory} history */
export function getCurrentReplayStep(history) {
  // The replay index only moves between the replay's own steps.
  return /** @type {ReplayStep} */ (history.replay.steps[history.replayIndex]);
}

/**
 * @param {LoadedHistory} history
 * @param {number} actionNumber
 */
export function getReplayStepIndexForAction(history, actionNumber) {
  return history.replay.steps.findIndex(
    (step) => step.kind === "action" && step.actionNumber === actionNumber,
  );
}

/**
 * @param {LoadedHistory} history
 * @param {ReplayStreet} street
 */
export function getReplayStepIndexForStreet(history, street) {
  const steps = history.replay.steps;
  const streetStepIndex = steps.findIndex(
    (step) => step.kind === "street" && step.street === street,
  );
  if (streetStepIndex >= 0) return streetStepIndex;
  const actionStepIndex = steps.findIndex(
    (step) => step.kind === "action" && step.street === street,
  );
  if (actionStepIndex >= 0) return actionStepIndex;
  return steps[0].street === street ? 0 : -1;
}

/**
 * @param {LoadedHistory} history
 * @param {number} stepIndex
 * @param {ReplayStreet} [street]
 */
export function getReplayEntryStatus(history, stepIndex, street) {
  const currentStep = getCurrentReplayStep(history);
  if (street && currentStep.street === street) return "active";
  if (stepIndex < 0) {
    return currentStep.kind === "result" ? "completed" : "future";
  }
  if (stepIndex > history.replayIndex) return "future";
  if (stepIndex < history.replayIndex) return "completed";
  return "active";
}

/** @param {LoadedHistory} history */
export function renderReplayControls(history) {
  const stepCount = history.replay.steps.length;
  const atStart = history.replayIndex <= 0;
  const atEnd = history.replayIndex >= stepCount - 1;
  const playLabel = history.isPlaying ? "Pause replay" : "Play replay";

  return html`
    <div class="replay-controls" role="group" aria-label="Hand replay">
      <button
        type="button"
        class="button button--compact"
        ?disabled=${atStart}
        @click=${() => {
          stepReplay(history, -1);
        }}
        aria-label="Previous replay step"
        title="Previous replay step"
      >
        <span class="button__icon">${ICONS.previousStep}</span>
      </button>
      <button
        type="button"
        class="button button--primary button--compact"
        @click=${() => {
          togglePlayback(history);
        }}
        aria-label=${playLabel}
        title=${playLabel}
      >
        <span class="button__icon">
          ${history.isPlaying ? ICONS.pause : ICONS.play}
        </span>
      </button>
      <button
        type="button"
        class="button button--compact"
        ?disabled=${atEnd}
        @click=${() => {
          stepReplay(history, 1);
        }}
        aria-label="Next replay step"
        title="Next replay step"
      >
        <span class="button__icon">${ICONS.nextStep}</span>
      </button>
    </div>
  `;
}
