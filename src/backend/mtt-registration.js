import { isEntryPeriodOpen } from "./mtt-entry-policy.js";
import { getUserAvatarRevision } from "./avatar.js";

/**
 * @param {import('./mtt.js').ManagedTournament} tournament
 * @param {import('./user.js').User} user
 */
export function addTournamentEntrant(tournament, user) {
  if (!user.email) throw new Error("sign up required to register");
  if (tournament.entrants.has(user.id)) {
    throw new Error("player already registered");
  }
  if (tournament.status !== "registration" && !isEntryPeriodOpen(tournament)) {
    throw new Error("registration is closed");
  }

  const avatarRevision = getUserAvatarRevision(user);
  tournament.entrants.set(user.id, {
    playerId: user.id,
    name: user.name,
    ...(avatarRevision ? { avatarRevision } : {}),
    state: { status: "registered" },
    stack: tournament.initialStack,
    handsPlayed: 0,
    rebuysUsed: 0,
    registrationOrder: tournament.nextRegistrationOrder,
  });
  tournament.nextRegistrationOrder += 1;
}

/**
 * @param {import('./mtt.js').TournamentEntrant} entrant
 * @param {import('./user.js').User} user
 */
export function showEntrantAs(entrant, user) {
  entrant.name = user.name;
  const avatarRevision = getUserAvatarRevision(user);
  if (avatarRevision) entrant.avatarRevision = avatarRevision;
  else delete entrant.avatarRevision;
}
