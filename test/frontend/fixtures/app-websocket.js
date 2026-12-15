/**
 * The app state the WebSocket handlers read and write, as a new app has it.
 * @param {string} [path]
 */
export function createApp(path = "/cash/testgame") {
  return {
    path,
    toasts: [],
    game: undefined,
    socialAction: undefined,
    tableLog: [],
    gameConnectionStatus: "disconnected",
    gameActionPending: false,
    _pendingGameActionId: undefined,
    _pendingGameActionTimeoutId: undefined,
    _activeGameId: undefined,
    _activeGamePath: undefined,
    _socket: undefined,
    _socketHealthCheck: undefined,
    _reconnectTimeoutId: undefined,
    _reconnectAttempt: 0,
    _awaitingGameSnapshot: false,
    _mttView: undefined,
    _historyListRefreshNonce: 0,
    _intentionalSocketCloses: new WeakSet(),
    _setMttLobbyOverride(allowMttLobby) {
      this._allowMttLobby = allowMttLobby;
    },
  };
}
