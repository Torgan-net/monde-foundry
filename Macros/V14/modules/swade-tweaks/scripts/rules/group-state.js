/**
 * Règles pures : état d'un groupe du suivi de combat (caché, vaincu),
 * choix du nouveau meneur et transfert de la carte d'initiative.
 *
 * Constat (export SWADE 6.0.4, Foundry 14.371) : la carte est portée par le meneur
 * (system.cardValue, suitValue, cardString, hasJoker…), les suiveurs ont null,
 * le groupe porte l'initiative (group.initiative).
 */

/** Champs de carte du combattant SWADE à transmettre au nouveau meneur */
const CARD_FIELDS = ["suitValue", "cardValue", "hasJoker", "cardString", "jokerBenniesGiven", "roundHeld"];

/** État « suiveur » d'un combattant SWADE (pas de carte) */
export const CLEARED_CARD = Object.freeze({ suitValue: null, cardValue: null, hasJoker: false, cardString: "" });

/**
 * Prochain meneur : membre suivant dans l'ordre donné, hors combat exclus, en bouclant.
 * @param {string[]} orderedIds  membres du groupe dans l'ordre du suivi
 * @param {string} currentId  meneur actuel
 * @param {(id:string) => boolean} isDefeated
 * @returns {string|null}
 */
export function nextLeaderId(orderedIds, currentId, isDefeated) {
  const start = orderedIds.indexOf(currentId);
  const n = orderedIds.length;
  for (let i = 1; i <= n; i++) {
    const id = orderedIds[(Math.max(start, -1) + i + n) % n];
    if (id !== currentId && !isDefeated(id)) return id;
  }
  return null;
}

/**
 * Carte portée par un combattant, ou null s'il n'en a pas.
 * @param {object|null} system  combatant.system
 */
export function extractCard(system) {
  if (system?.cardValue == null) return null;
  const card = {};
  for (const k of CARD_FIELDS) if (k in system) card[k] = system[k];
  return card;
}

/**
 * Écritures pour transmettre la carte de l'ancien meneur au nouveau.
 * @param {object|null} oldCard  carte de l'ancien meneur (extractCard)
 * @param {object|null} newSystem  system du nouveau meneur
 * @returns {{toNew:object, toOld:object}|null}  null si rien à transmettre
 */
export function computeCardTransfer(oldCard, newSystem) {
  if (!oldCard) return null;
  if (extractCard(newSystem)) return null; // il a déjà sa propre carte
  return { toNew: { ...oldCard }, toOld: { ...CLEARED_CARD } };
}

/**
 * Affichage d'un groupe dans le suivi de combat.
 * Les joueurs ne voient pas un groupe dont tous les membres sont cachés ;
 * le MJ le voit (SWADE le grise déjà). Un groupe vide n'est ni retiré ni marqué.
 * @param {{hidden:boolean, defeated:boolean, empty?:boolean}} state
 * @param {boolean} isGM
 * @returns {{remove:boolean, defeated:boolean}}
 */
export function groupDisplay({ hidden, defeated, empty = false }, isGM) {
  if (empty) return { remove: false, defeated: false };
  return { remove: Boolean(hidden && !isGM), defeated: Boolean(defeated) };
}
