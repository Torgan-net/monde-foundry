/**
 * Passagers : personnages à bord sans poste (souvent des PJ hors action pendant une poursuite).
 *  - ils sont listés avec leurs états ;
 *  - leurs joueurs voient la fiche du véhicule (droit Observateur accordé, puis rendu au départ).
 */
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installFoundryStubs, makeVehicle, makeCharacter } from "../helpers/foundry-stubs.js";
import { normalizePassengers, passengerLoad, viewerGrants, OBSERVER, INHERIT } from "../../scripts/rules/passengers.js";

test("Liste des passagers : ancien format (UUID) et nouveau (UUID + nombre), doublons et vides retirés", () => {
  assert.deepEqual(normalizePassengers(["Actor.A", "", null, { uuid: "Actor.B", count: "12" }, "Actor.A", { uuid: "Actor.C", count: 0 }]),
    [{ uuid: "Actor.A", count: 1 }, { uuid: "Actor.B", count: 12 }, { uuid: "Actor.C", count: 1 }]);
  assert.deepEqual(normalizePassengers(undefined), []);
});

test("Charge en passagers : nommés (avec leur nombre) + anonymes, contre les places", () => {
  const list = [{ uuid: "Actor.A", count: 1 }, { uuid: "Actor.M", count: 12 }];
  assert.deepEqual(passengerLoad(list, { anonymous: 2, max: 20 }), { named: 13, anonymous: 2, total: 15, max: 20, over: false, free: 5 });
  assert.deepEqual(passengerLoad(list, { anonymous: 0, max: 10 }), { named: 13, anonymous: 0, total: 13, max: 10, over: true, free: 0 });
  // Ancien véhicule : anonymes déduits du compteur « à bord » saisi avant.
  assert.equal(passengerLoad(list, { legacyValue: 16, max: 20 }).anonymous, 3);
  // Pas de places définies : pas de surcharge.
  assert.equal(passengerLoad(list, { max: 0 }).over, false);
});

test("Droits de vue : Observateur accordé aux joueurs à bord, rendu quand ils descendent", () => {
  // u1 à bord sans droit, u2 déjà propriétaire, u3 accordé auparavant mais descendu.
  const r = viewerGrants({ aboard: ["u1", "u2"], ownership: { default: 0, u2: 3, u3: 2 }, granted: { u3: INHERIT } });
  assert.deepEqual(r.updates, { u1: OBSERVER, u3: INHERIT });
  assert.deepEqual(r.granted, { u1: INHERIT });
  // Rien à changer : déjà accordé et toujours à bord.
  assert.deepEqual(viewerGrants({ aboard: ["u1"], ownership: { u1: 2 }, granted: { u1: 0 } }), { updates: {}, granted: { u1: 0 } });
  // Le MJ a relevé le droit entre-temps : on ne le reprend pas.
  assert.deepEqual(viewerGrants({ aboard: [], ownership: { u1: 3 }, granted: { u1: 0 } }), { updates: {}, granted: {} });
  // Droit par défaut suffisant (Observateur pour tous) : rien à accorder.
  assert.deepEqual(viewerGrants({ aboard: ["u1"], ownership: { default: 2 }, granted: {} }), { updates: {}, granted: {} });
});

let env, P;
const players = [];
before(async () => {
  env = installFoundryStubs();
  P = await import("../../scripts/services/passengers.js");
});
beforeEach(() => {
  players.length = 0;
  players.push({ id: "pj1", isGM: false, name: "Alice" }, { id: "gm", isGM: true, name: "MJ" });
  game.users = Object.assign([...players], { activeGM: { isSelf: true }, get: (id) => players.find((u) => u.id === id) });
});

function pc(uuid, name, ownerIds) {
  const a = makeCharacter({ uuid, name });
  a.prototypeToken = { actorLink: true };
  a.testUserPermission = (u, level) => level === "OWNER" && ownerIds.includes(u.id);
  env.actors[uuid] = a;
  return a;
}
function ship() {
  const v = makeVehicle({ system: { crew: { members: [], optional: { value: 0, max: 4 } } }, flags: { postes: [] } });
  v.ownership = { default: 0 };
  const base = v.update;
  v.update = async (data) => { await base(data); for (const [k, val] of Object.entries(data)) if (k.startsWith("ownership.")) v.ownership[k.slice(10)] = val; };
  env.actors[v.uuid] = v;
  return v;
}

test("Ajout d'un PJ passager : listé, compté à bord, son joueur voit la fiche ; retrait : droit rendu", async () => {
  const v = ship();
  const alice = pc("Actor.A", "Aïko", ["pj1"]);
  await P.addPassenger(v, "Actor.A");
  assert.deepEqual(v.getFlag("swade-vehicle", "passengers"), [{ uuid: "Actor.A", count: 1 }]);
  assert.equal(v.system.crew.optional.value, 1);
  assert.equal(v.ownership.pj1, OBSERVER);
  alice.statuses.add("shaken");
  const list = P.getPassengers(v);
  assert.equal(list[0].actor, alice);
  await P.addPassenger(v, "Actor.A");                       // pas de doublon
  assert.equal(v.system.crew.optional.value, 1);
  await P.setPassengerCount(v, "Actor.A", 5);               // un PJ (acteur lié) compte pour 1
  assert.equal(P.getPassengers(v)[0].count, 1);
  await P.removePassenger(v, "Actor.A");
  assert.deepEqual(v.getFlag("swade-vehicle", "passengers"), []);
  assert.equal(v.system.crew.optional.value, 0);
  assert.equal(v.ownership.pj1, INHERIT);
});

test("Un occupant de poste ne peut pas être aussi passager", async () => {
  const v = ship();
  pc("Actor.A", "Aïko", ["pj1"]);
  await v.setFlag("swade-vehicle", "postes", [{ id: "p1", type: "pilote", occupant: "Actor.A" }]);
  await P.addPassenger(v, "Actor.A");
  assert.deepEqual(v.getFlag("swade-vehicle", "passengers") ?? [], []);
  assert.equal(env.calls.notifications.length > 0, true);
});

test("Les joueurs des occupants de postes voient aussi la fiche", async () => {
  const v = ship();
  pc("Actor.B", "Bo", ["pj1"]);
  await v.setFlag("swade-vehicle", "postes", [{ id: "p1", type: "pilote", occupant: "Actor.B" }]);
  await P.syncViewers(v);
  assert.equal(v.ownership.pj1, OBSERVER);
});

test("Groupe d'Extras : nombre précisé, compté à bord ; anonymes ; alerte de surcharge", async () => {
  const v = ship();                                          // 4 places
  const marine = makeCharacter({ uuid: "Actor.MI", name: "Marines (Far Star)", wildcard: false });
  marine.prototypeToken = { actorLink: true };
  marine.getFlag = (s, k) => (k === "instanceFor" ? "Actor.V" : undefined); // instance propre au véhicule
  env.actors[marine.uuid] = marine;
  await P.addPassenger(v, "Actor.MI", { count: 3 });
  assert.deepEqual(P.getPassengers(v).map((p) => [p.count, p.group]), [[3, true]]);
  assert.equal(v.system.crew.optional.value, 3);
  await P.setPassengerCount(v, "Actor.MI", 6);
  assert.equal(v.system.crew.optional.value, 6);
  await P.setAnonymousPassengers(v, 2);
  assert.equal(v.system.crew.optional.value, 8);
  assert.deepEqual(P.passengerLoadOf(v), { named: 6, anonymous: 2, total: 8, max: 4, over: true, free: 0 });
  await P.removePassenger(v, "Actor.MI");
  assert.equal(v.system.crew.optional.value, 2);
});

test("États du véhicule : les passagers sont à bord comme l'équipage", async () => {
  const { aboardActors } = await import("../../scripts/services/crew.js");
  const v = ship();
  pc("Actor.A", "Aïko", ["pj1"]);
  pc("Actor.B", "Bo", ["pj1"]);
  v.system.crew.members = [{ uuid: "Actor.B", role: "operator" }];
  await v.setFlag("swade-vehicle", "passengers", [{ uuid: "Actor.A", count: 1 }]);
  assert.deepEqual(aboardActors(v).map((e) => e.actor.name), ["Bo", "Aïko"]);
});
