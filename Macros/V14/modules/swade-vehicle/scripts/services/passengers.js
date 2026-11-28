import { MODULE_ID } from "../constants.js";
import { normalizePassengers, passengerLoad, viewerGrants } from "../rules/passengers.js";
import { actorFromUuid } from "./foundry-utils.js";
import { crewUuidFor, pruneInstances, referencedActors } from "./instances.js";

/*
 * Passagers : personnages à bord sans poste (PJ qui ne participent pas à une poursuite, troupes transportées…).
 *  - Un passager est un acteur ; un groupe d'Extras (acteur non lié) porte un nombre (ex. 12 Marines).
 *  - Les passagers anonymes sont un simple nombre.
 *  - Le total (nommés + anonymes) est recopié dans system.crew.optional.value et comparé aux places.
 *  - Ils reçoivent les états du véhicule (Distrait, Vulnérable) comme l'équipage (voir crew.js).
 * Les joueurs des personnages à bord (passagers, occupants, soutiens) reçoivent le droit Observateur
 * sur le véhicule pour voir sa fiche ; le module le leur retire quand ils descendent.
 * Flags : passengers ([{ uuid, count }]), passengersAnonymous, viewGrants ([[utilisateur, droit d'avant]]).
 */

const listOf = (vehicle) => normalizePassengers(vehicle.getFlag(MODULE_ID, "passengers"));
export const passengerUuids = (vehicle) => listOf(vehicle).map((p) => p.uuid);

/** Un acteur qui peut représenter plusieurs personnes : Extra non lié, instance, acteur de jeton. Un PJ lié compte pour 1. */
export function isGroupActor(actor) {
  if (!actor) return true;
  if (actor.isToken || actor.getFlag?.(MODULE_ID, "instanceFor")) return true;
  return actor.prototypeToken?.actorLink !== true;
}

/** Passagers : [{ uuid, actor, count, group }] (actor null si introuvable ; count 1 pour un acteur lié). */
export function getPassengers(vehicle) {
  return listOf(vehicle).map(({ uuid, count }) => {
    const actor = actorFromUuid(uuid);
    const group = isGroupActor(actor);
    return { uuid, actor, count: group ? count : 1, group };
  });
}

/** Charge en passagers : { named, anonymous, total, max, over, free }. */
export function passengerLoadOf(vehicle) {
  const opt = vehicle.system?.crew?.optional ?? {};
  return passengerLoad(getPassengers(vehicle), { anonymous: vehicle.getFlag(MODULE_ID, "passengersAnonymous"), legacyValue: opt.value, max: opt.max });
}

/** Ancien véhicule : fige le nombre d'anonymes (déduit du compteur saisi) avant de modifier la liste. */
async function ensureAnonymous(vehicle) {
  if (vehicle.getFlag(MODULE_ID, "passengersAnonymous") === undefined) {
    await vehicle.setFlag(MODULE_ID, "passengersAnonymous", passengerLoadOf(vehicle).anonymous);
  }
}

/** Recopie le total à bord dans le compteur du système, et signale une surcharge. */
async function syncOnBoard(vehicle) {
  const load = passengerLoadOf(vehicle);
  if (vehicle.system?.crew?.optional && vehicle.system.crew.optional.value !== load.total) {
    await vehicle.update({ "system.crew.optional.value": load.total });
  }
  if (load.over) ui.notifications.warn(`${vehicle.name} : ${load.total} passagers pour ${load.max} places.`);
  return load;
}

async function saveList(vehicle, list) {
  await vehicle.setFlag(MODULE_ID, "passengers", list.map(({ uuid, count }) => ({ uuid, count })));
}

/** Ajoute un passager (un Extra non lié devient une instance propre au véhicule). Renvoie l'UUID retenu. */
export async function addPassenger(vehicle, uuid, { count = 1 } = {}) {
  const actor = actorFromUuid(uuid);
  if (actor?.type === "vehicle") { ui.notifications.warn("Un véhicule ne peut pas être passager."); return null; }
  const postes = vehicle.getFlag(MODULE_ID, "postes") ?? [];
  if (postes.some((p) => p.occupant === uuid)) {
    ui.notifications.warn(`${actor?.name ?? "Cet acteur"} occupe déjà un poste.`);
    return null;
  }
  const list = listOf(vehicle);
  if (list.some((p) => p.uuid === uuid)) return uuid;
  await ensureAnonymous(vehicle);
  const ref = await crewUuidFor(vehicle, uuid);
  if (list.some((p) => p.uuid === ref)) return ref;
  await saveList(vehicle, [...list, { uuid: ref, count: Math.max(1, parseInt(count, 10) || 1) }]);
  await syncOnBoard(vehicle);
  await syncViewers(vehicle);
  return ref;
}

/** Nombre de personnes d'un passager (groupe d'Extras). Sans effet sur un acteur lié (compte pour 1). */
export async function setPassengerCount(vehicle, uuid, count) {
  const list = listOf(vehicle);
  const p = list.find((x) => x.uuid === uuid);
  if (!p) return;
  if (!isGroupActor(actorFromUuid(uuid))) return;
  await ensureAnonymous(vehicle);
  p.count = Math.max(1, parseInt(count, 10) || 1);
  await saveList(vehicle, list);
  await syncOnBoard(vehicle);
}

/** Nombre de passagers anonymes. */
export async function setAnonymousPassengers(vehicle, count) {
  await vehicle.setFlag(MODULE_ID, "passengersAnonymous", Math.max(0, parseInt(count, 10) || 0));
  await syncOnBoard(vehicle);
}

/** Retire un passager (son instance éventuelle est supprimée). */
export async function removePassenger(vehicle, uuid) {
  const list = listOf(vehicle);
  if (!list.some((p) => p.uuid === uuid)) return;
  await ensureAnonymous(vehicle);
  const rest = list.filter((p) => p.uuid !== uuid);
  await saveList(vehicle, rest);
  await syncOnBoard(vehicle);
  await pruneInstances(vehicle, referencedActors(vehicle.getFlag(MODULE_ID, "postes"), vehicle.system?.crew?.members, rest.map((p) => p.uuid)));
  await syncViewers(vehicle);
}

/** Joueurs (hors MJ) propriétaires d'un des personnages à bord. */
function aboardUsers(vehicle) {
  const uuids = referencedActors(vehicle.getFlag(MODULE_ID, "postes"), vehicle.system?.crew?.members, passengerUuids(vehicle));
  const actors = [...uuids].map(actorFromUuid).filter(Boolean);
  const users = game.users?.filter?.((u) => !u.isGM) ?? [];
  return users.filter((u) => actors.some((a) => a.testUserPermission?.(u, "OWNER"))).map((u) => u.id);
}

/** Met à jour les droits de vue du véhicule pour les joueurs à bord (MJ seulement). */
export async function syncViewers(vehicle) {
  if (!game.user.isGM) return;
  const granted = Object.fromEntries(vehicle.getFlag(MODULE_ID, "viewGrants") ?? []);
  const r = viewerGrants({ aboard: aboardUsers(vehicle), ownership: vehicle.ownership ?? {}, granted });
  const updates = Object.fromEntries(Object.entries(r.updates).map(([uid, level]) => [`ownership.${uid}`, level]));
  if (Object.keys(updates).length) await vehicle.update(updates);
  await vehicle.setFlag(MODULE_ID, "viewGrants", Object.entries(r.granted));
}
