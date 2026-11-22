/**
 * Application-defined WebSocket close codes (RFC 6455 §7.4.2, 4000–4999).
 * Browsers report failed HTTP upgrades and network drops alike as 1006, so
 * the server closes with an explicit code when a live resource is gone.
 */
export const WS_CLOSE_GAME_NOT_FOUND = 4404;
