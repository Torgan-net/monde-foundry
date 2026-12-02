/**
 * Service : état des groupes du suivi de combat.
 * - meneur hors combat → le membre suivant devient meneur ;
 * - changement de meneur (manuel ou automatique) → la carte du groupe suit ;
 * - groupe entièrement caché → invisible pour les joueurs ;
 * - groupe entièrement hors combat → marqué « vaincu ».
 */
import { MODULE_ID, WRITE_FLAG } from "../constants.js";
import { nextLeaderId, extractCard, computeCardTransfer, groupDisplay } from "../rules/group-state.js";
import { getLeader, groupOf, syncGroup } from "./groups.js";

/** Option d'update qui transporte l'état de l'ancien meneur jusqu'au MJ actif */
export const SNAPSHOT_KEY = `${MODULE_ID}.leaderSnapshot`;

/** Option d'update : instantanés des groupes menés par un combattant mis hors combat */
export const DEFEAT_KEY = `${MODULE_ID}.defeatSnapshot`;

const isAutomationClient = () => !!game.users.activeGM?.isSelf;

/* ---------- Mémoire des cartes des meneurs ----------
   SWADE 6.0.4, au changement de meneur : 1) efface la carte de l'ancien meneur,
   2) efface l'initiative du groupe, 3) change le meneur. À l'étape 3, plus rien
   ne dit quelle était la carte : chaque client la garde donc en mémoire, et la met
   de côté quelques instants quand SWADE l'efface. */

/** Délai pendant lequel une carte effacée peut encore passer au nouveau meneur (ms) */
export const PENDING_MAX_AGE = 3000;

const lastCards = new Map();      // groupId → { leaderId, card, initiative }
const pendingClears = new Map();  // groupId → { leaderId, card, initiative, at }

export function resetCardMemory() {
  lastCards.clear();
  pendingClears.clear();
}

const groupsLedBy = (combatant) =>
  [...(combatant.parent?.groups ?? [])].filter((g) => g.system?.leader === combatant.id);

function remember(group, leader) {
  const card = extractCard(leader?.system);
  if (!card) return;
  lastCards.set(group.id, { leaderId: leader.id, card, initiative: leader.initiative ?? group.initiative ?? null });
}

/** Mémorise les cartes des meneurs d'un combat (chargement du monde en plein combat) */
export function seedCardMemory(combat) {
  for (const group of combat?.groups ?? []) remember(group, getLeader(group));
}

/**
 * updateCombatant (tous les clients) : suit la carte des meneurs.
 * Carte reçue → mémorisée ; carte effacée → mise de côté pour un éventuel changement de meneur.
 */
export function trackCard(combatant, changes) {
  if (!changes?.system || !("cardValue" in changes.system)) return;
  for (const group of groupsLedBy(combatant)) {
    if (changes.system.cardValue != null) {
      remember(group, combatant);
      pendingClears.delete(group.id);
    } else {
      const known = lastCards.get(group.id);
      if (known?.leaderId === combatant.id) pendingClears.set(group.id, { ...known, at: Date.now() });
    }
  }
}

/** Carte mise de côté récemment pour ce groupe, consommée à la lecture */
function takePending(group, newLeaderId) {
  const p = pendingClears.get(group.id);
  if (!p) return null;
  pendingClears.delete(group.id);
  if (Date.now() - p.at > PENDING_MAX_AGE || p.leaderId === newLeaderId) return null;
  return { from: p.leaderId, initiative: p.initiative, card: p.card };
}

/** Nouvelle valeur de system.leader dans un changement, ou undefined */
function newLeaderIn(changes) {
  if (changes && "system.leader" in changes) return changes["system.leader"];
  return changes?.system && "leader" in changes.system ? changes.system.leader : undefined;
}

function snapshotOf(group) {
  const leader = getLeader(group);
  return {
    from: group.system?.leader ?? null,
    initiative: group.initiative ?? null,
    card: extractCard(leader?.system)
  };
}

/**
 * preUpdateCombatantGroup (client qui fait le changement) :
 * mémorise l'ancien meneur, sa carte et l'initiative du groupe dans les options.
 */
export function snapshotLeaderChange(group, changes, options) {
  const next = newLeaderIn(changes);
  if (next === undefined || next === group.system?.leader) return;
  if (options[SNAPSHOT_KEY]) return; // déjà fourni (promotion automatique)
  options[SNAPSHOT_KEY] = snapshotOf(group);
}

/**
 * preUpdateCombatant (client qui fait le changement) : avant qu'un meneur soit mis
 * hors combat, mémorise la carte de ses groupes (SWADE l'efface ensuite).
 */
export function snapshotDefeat(combatant, changes, options) {
  if (changes?.defeated !== true) return;
  const snaps = {};
  for (const group of combatant.parent?.groups ?? []) {
    if (group.system?.leader === combatant.id) snaps[group.id] = snapshotOf(group);
  }
  if (Object.keys(snaps).length) options[DEFEAT_KEY] = snaps;
}

/**
 * updateCombatantGroup (MJ actif) : la carte de l'ancien meneur passe au nouveau,
 * l'ancien redevient suiveur s'il est resté dans le groupe, l'initiative du groupe est rétablie.
 */
export async function applyLeaderChange(group, options) {
  if (!isAutomationClient()) return;
  const leader = getLeader(group);
  if (!leader) return;

  // Instantané de preUpdate s'il porte une carte, sinon carte que SWADE vient d'effacer
  let snap = options?.[SNAPSHOT_KEY] ?? null;
  if (!snap?.card) snap = takePending(group, leader.id) ?? snap;
  if (!snap || leader.id === snap.from) return;

  const initiative = snap.initiative ?? group.system?.lastInitiative ?? null;
  const transfer = computeCardTransfer(snap.card, leader.system);
  if (transfer) {
    const update = { system: transfer.toNew };
    if (initiative != null) update.initiative = initiative;
    await leader.update(update, { [WRITE_FLAG]: true });
    const old = group.parent?.combatants.get(snap.from);
    if (old && groupOf(old)?.id === group.id && extractCard(old.system)) {
      await old.update({ system: transfer.toOld }, { [WRITE_FLAG]: true });
    }
  }
  if (transfer && initiative != null && group.initiative !== initiative) {
    await group.update({ initiative }, { [WRITE_FLAG]: true });
  }
}

/** Membres d'un groupe dans l'ordre du suivi (membres absents de l'ordre à la fin) */
function orderedMemberIds(group) {
  const members = [...(group.members ?? [])];
  const ids = new Set(members.map((m) => m.id));
  const ordered = (group.parent?.turns ?? []).map((t) => t?.id).filter((id) => ids.has(id));
  for (const m of members) if (!ordered.includes(m.id)) ordered.push(m.id);
  return ordered;
}

/**
 * updateCombatant (MJ actif) : un meneur mis hors combat passe la main
 * au membre suivant encore en combat, qui reprend la carte du groupe.
 */
export async function promoteNextLeader(combatant, changes, updateOptions = {}) {
  if (changes?.defeated !== true || !isAutomationClient()) return;
  const combat = combatant.parent;
  for (const group of combat?.groups ?? []) {
    if (group.system?.leader !== combatant.id) continue;
    const next = nextLeaderId(orderedMemberIds(group), combatant.id,
      (id) => Boolean(combat.combatants.get(id)?.defeated));
    if (!next) continue;

    let snap = updateOptions?.[DEFEAT_KEY]?.[group.id] ?? snapshotOf(group);
    if (!snap.card) {
      const known = lastCards.get(group.id);
      if (known?.leaderId === combatant.id) snap = { from: combatant.id, initiative: known.initiative, card: known.card };
    }
    const options = { [WRITE_FLAG]: true, [SNAPSHOT_KEY]: snap };
    await group.update({ "system.leader": next }, options);
    await applyLeaderChange(group, options);
    await syncGroup(group); // nom et image d'après le nouveau meneur
  }
}

/**
 * Rendu du suivi de combat : retire pour les joueurs les groupes entièrement cachés,
 * marque les groupes entièrement hors combat.
 * @param {Combat|null} combat  combat affiché
 * @param {ParentNode} root  élément du suivi
 * @param {boolean} isGM
 */
export function decorateTracker(combat, root, isGM) {
  if (!combat || !root?.querySelectorAll) return;
  for (const li of root.querySelectorAll("li.combatant-group[data-group-id]")) {
    const group = combat.groups?.get(li.dataset.groupId);
    if (!group) continue;
    const empty = (group.members?.size ?? 0) === 0;
    const { remove, defeated } = groupDisplay({ hidden: group.hidden, defeated: group.defeated, empty }, isGM);
    if (remove) { li.remove(); continue; }
    li.classList.toggle("swade-tweaks--defeated", defeated);
  }
}
