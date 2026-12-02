import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { installFoundryStubs, makeStartedCombat, makeCombatant } from "../helpers/foundry-stubs.js";
import { WRITE_FLAG } from "../../scripts/constants.js";
import {
  SNAPSHOT_KEY, snapshotLeaderChange, applyLeaderChange, promoteNextLeader, decorateTracker
} from "../../scripts/services/group-state.js";

beforeEach(() => installFoundryStubs());

const CARD = { suitValue: 3, cardValue: 7, hasJoker: false, cardString: "7♥", jokerBenniesGiven: false, turnLost: false, firstRound: 0 };

function scene({ leader = "a", order = ["a", "b", "c", "z"] } = {}) {
  const a = makeCombatant({ id: "a", name: "Ada", group: "g1", system: { ...CARD } });
  const b = makeCombatant({ id: "b", name: "Bran", group: "g1" });
  const c = makeCombatant({ id: "c", name: "Cole", group: "g1" });
  const z = makeCombatant({ id: "z", name: "Zed" });
  const combat = makeStartedCombat({
    combatants: [a, b, c, z],
    groups: [{ id: "g1", name: "Groupe d'Ada", leader, initiative: 7.3 }],
    order
  });
  return { combat, group: combat.groups.get("g1"), a, b, c, z };
}

/* ---------- Changement de meneur manuel ---------- */

test("snapshotLeaderChange : mémorise l'ancien meneur, sa carte et l'initiative", () => {
  const { group } = scene();
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  assert.deepEqual(options[SNAPSHOT_KEY], {
    from: "a", initiative: 7.3,
    card: { suitValue: 3, cardValue: 7, hasJoker: false, cardString: "7♥", jokerBenniesGiven: false }
  });
});

test("snapshotLeaderChange : clé à plat « system.leader » reconnue", () => {
  const { group } = scene();
  const options = {};
  snapshotLeaderChange(group, { "system.leader": "b" }, options);
  assert.equal(options[SNAPSHOT_KEY].from, "a");
});

test("snapshotLeaderChange : pas de changement de meneur → rien", () => {
  const { group } = scene();
  const options = {};
  snapshotLeaderChange(group, { name: "X" }, options);
  snapshotLeaderChange(group, { system: { leader: "a" } }, options);
  assert.equal(options[SNAPSHOT_KEY], undefined);
});

test("applyLeaderChange : la carte passe au nouveau meneur, l'ancien redevient suiveur", async () => {
  const { group, a, b } = scene();
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  group.system.leader = "b";
  group.initiative = null; // ce que SWADE ferait en perdant la carte
  await applyLeaderChange(group, options);

  assert.equal(b.system.cardValue, 7);
  assert.equal(b.system.cardString, "7♥");
  assert.equal(b.writes[0].options[WRITE_FLAG], true);
  assert.equal(a.system.cardValue, null);
  assert.equal(group.initiative, 7.3);
  assert.equal(group.writes.at(-1).options[WRITE_FLAG], true);
});

test("applyLeaderChange : initiative du groupe intacte → pas d'écriture sur le groupe", async () => {
  const { group } = scene();
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  group.system.leader = "b";
  await applyLeaderChange(group, options);
  assert.equal(group.writes.length, 0);
});

test("applyLeaderChange : ancien meneur sorti du groupe → il garde sa carte", async () => {
  const { group, a, b } = scene();
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  group.system.leader = "b";
  a.group = null;
  await applyLeaderChange(group, options);
  assert.equal(b.system.cardValue, 7);
  assert.equal(a.writes.length, 0);
});

test("applyLeaderChange : sans instantané → rien", async () => {
  const { group, b } = scene();
  await applyLeaderChange(group, {});
  assert.equal(b.writes.length, 0);
});

test("applyLeaderChange : pas le MJ actif → rien", async () => {
  const { group, b } = scene();
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  group.system.leader = "b";
  game.users.activeGM.isSelf = false;
  await applyLeaderChange(group, options);
  assert.equal(b.writes.length, 0);
});

/* ---------- Meneur hors combat ---------- */

test("promoteNextLeader : le suivant devient meneur et reprend la carte", async () => {
  const { group, a, b } = scene();
  a.defeated = true;
  await promoteNextLeader(a, { defeated: true });
  assert.equal(group.system.leader, "b");
  const w = group.writes.find((x) => x.changes["system.leader"]);
  assert.equal(w.options[WRITE_FLAG], true);
  assert.equal(b.system.cardValue, 7);
  assert.equal(a.system.cardValue, null);
});

test("promoteNextLeader : suit l'ordre du suivi et saute les hors combat", async () => {
  const { group, a, b } = scene({ order: ["a", "c", "b", "z"] });
  a.defeated = true;
  await promoteNextLeader(a, { defeated: true });
  assert.equal(group.system.leader, "c");
  b.defeated = false;
});

test("promoteNextLeader : tous hors combat → meneur inchangé", async () => {
  const { group, a, b, c } = scene();
  a.defeated = b.defeated = c.defeated = true;
  await promoteNextLeader(a, { defeated: true });
  assert.equal(group.system.leader, "a");
  assert.equal(group.writes.length, 0);
});

test("promoteNextLeader : un suiveur hors combat → rien", async () => {
  const { group, b } = scene();
  b.defeated = true;
  await promoteNextLeader(b, { defeated: true });
  assert.equal(group.writes.length, 0);
});

test("promoteNextLeader : retour en combat → rien", async () => {
  const { group, a } = scene();
  await promoteNextLeader(a, { defeated: false });
  assert.equal(group.writes.length, 0);
});

test("promoteNextLeader : pas le MJ actif → rien", async () => {
  const { group, a } = scene();
  a.defeated = true;
  game.users.activeGM.isSelf = false;
  await promoteNextLeader(a, { defeated: true });
  assert.equal(group.writes.length, 0);
});

/* ---------- Affichage du suivi ---------- */

function fakeRoot(groupIds) {
  const items = groupIds.map((id) => {
    const classes = new Set(["combatant-group"]);
    return {
      dataset: { groupId: id },
      removed: false,
      remove() { this.removed = true; },
      classList: {
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      }
    };
  });
  return { items, querySelectorAll: (sel) => (sel === "li.combatant-group[data-group-id]" ? items : []) };
}

test("decorateTracker : joueur, groupe entièrement caché → retiré", () => {
  const { combat, a, b, c } = scene();
  a.hidden = b.hidden = c.hidden = true;
  const root = fakeRoot(["g1"]);
  decorateTracker(combat, root, false);
  assert.equal(root.items[0].removed, true);
});

test("decorateTracker : MJ, groupe caché → conservé", () => {
  const { combat, a, b, c } = scene();
  a.hidden = b.hidden = c.hidden = true;
  const root = fakeRoot(["g1"]);
  decorateTracker(combat, root, true);
  assert.equal(root.items[0].removed, false);
});

test("decorateTracker : groupe partiellement caché → visible", () => {
  const { combat, a } = scene();
  a.hidden = true;
  const root = fakeRoot(["g1"]);
  decorateTracker(combat, root, false);
  assert.equal(root.items[0].removed, false);
});

test("decorateTracker : tous hors combat → classe « vaincu »", () => {
  const { combat, a, b, c } = scene();
  a.defeated = b.defeated = c.defeated = true;
  const root = fakeRoot(["g1"]);
  decorateTracker(combat, root, true);
  assert.equal(root.items[0].classList.contains("swade-tweaks--defeated"), true);
});

test("decorateTracker : un membre encore actif → pas « vaincu »", () => {
  const { combat, a, b } = scene();
  a.defeated = b.defeated = true;
  const root = fakeRoot(["g1"]);
  decorateTracker(combat, root, true);
  assert.equal(root.items[0].classList.contains("swade-tweaks--defeated"), false);
});

test("decorateTracker : sans combat ou groupe inconnu → sans erreur", () => {
  decorateTracker(null, fakeRoot(["g1"]), false);
  const { combat } = scene();
  decorateTracker(combat, fakeRoot(["inconnu"]), false);
});

/* ---------- Constat SWADE 6.0.4 : la carte de l'ancien meneur est effacée ---------- */

import { snapshotDefeat, DEFEAT_KEY } from "../../scripts/services/group-state.js";

test("snapshotDefeat : mémorise la carte du groupe mené avant la mise hors combat", () => {
  const { a } = scene();
  const options = {};
  snapshotDefeat(a, { defeated: true }, options);
  assert.equal(options[DEFEAT_KEY].g1.card.cardValue, 7);
  assert.equal(options[DEFEAT_KEY].g1.initiative, 7.3);
});

test("snapshotDefeat : suiveur, ou retour en combat → rien", () => {
  const { a, b } = scene();
  const options = {};
  snapshotDefeat(b, { defeated: true }, options);
  snapshotDefeat(a, { defeated: false }, options);
  assert.equal(options[DEFEAT_KEY], undefined);
});

test("promoteNextLeader : carte et initiative effacées par SWADE → reprises de l'instantané", async () => {
  const { group, a, b } = scene();
  const options = {};
  snapshotDefeat(a, { defeated: true }, options);
  // SWADE efface la carte de l'ancien meneur et l'initiative du groupe
  Object.assign(a.system, { suitValue: null, cardValue: null, cardString: "" });
  group.initiative = null;
  a.defeated = true;
  await promoteNextLeader(a, { defeated: true }, options);
  assert.equal(group.system.leader, "b");
  assert.equal(b.system.cardValue, 7);
  assert.equal(b.system.cardString, "7♥");
  assert.equal(group.initiative, 7.3);
});

test("snapshotLeaderChange : n'écrase pas un instantané déjà fourni", () => {
  const { group } = scene();
  const options = { [SNAPSHOT_KEY]: { from: "a", initiative: 7.3, card: { cardValue: 7 } } };
  Object.assign(group.parent.combatants.get("a").system, { cardValue: null });
  snapshotLeaderChange(group, { "system.leader": "b" }, options);
  assert.equal(options[SNAPSHOT_KEY].card.cardValue, 7);
});

/* ---------- Séquence réelle SWADE 6.0.4 (journal du 2/12) ----------
   1. carte de l'ancien meneur effacée ; 2. initiative du groupe effacée ;
   3. changement de meneur, sans carte dans l'instantané. */

import { trackCard, seedCardMemory, resetCardMemory, PENDING_MAX_AGE } from "../../scripts/services/group-state.js";

const ACE = { cardValue: 14, suitValue: 3, hasJoker: false, cardString: "A♥" };

function swadeLeaderChange({ delay = 20 } = {}) {
  resetCardMemory();
  const s = scene();
  const { group, a } = s;
  // Distribution : SWADE donne la carte au meneur, puis l'initiative au groupe
  Object.assign(a.system, ACE);
  a.initiative = 14.3;
  trackCard(a, { initiative: 14.3, system: { ...ACE } });
  group.initiative = 14.3;

  // 1. SWADE efface la carte de l'ancien meneur
  const t0 = Date.now();
  Object.assign(a.system, { suitValue: null, cardValue: null, cardString: "", lastInitiative: 14.3 });
  a.initiative = null;
  trackCard(a, { initiative: null, system: { suitValue: null, cardValue: null, cardString: "", lastInitiative: 14.3 } });
  // 2. puis l'initiative du groupe
  group.initiative = null;
  group.system.lastInitiative = 14.3;
  // 3. puis le meneur ; l'instantané de preUpdate est vide
  const options = {};
  snapshotLeaderChange(group, { system: { leader: "b" } }, options);
  group.system.leader = "b";
  return { ...s, options, now: t0 + delay };
}

async function withNow(now, fn) {
  const real = Date.now;
  Date.now = () => now;
  try { return await fn(); } finally { Date.now = real; }
}

test("séquence SWADE : la carte effacée juste avant passe au nouveau meneur", async () => {
  const { group, b, options, now } = swadeLeaderChange();
  assert.equal(options[SNAPSHOT_KEY].card, null); // ce que montrait le journal
  await withNow(now, () => applyLeaderChange(group, options));
  assert.equal(b.system.cardValue, 14);
  assert.equal(b.system.cardString, "A♥");
  assert.equal(b.initiative, 14.3);
  assert.equal(group.initiative, 14.3);
});

test("séquence SWADE : l'ancien meneur déjà vidé par SWADE n'est pas réécrit", async () => {
  const { group, a, options, now } = swadeLeaderChange();
  await withNow(now, () => applyLeaderChange(group, options));
  assert.equal(a.writes.length, 0);
});

test("séquence SWADE : carte effacée il y a trop longtemps (fin de round) → rien", async () => {
  const { group, b, options, now } = swadeLeaderChange({ delay: PENDING_MAX_AGE + 1000 });
  await withNow(now, () => applyLeaderChange(group, options));
  assert.equal(b.system.cardValue, null);
});

test("séquence SWADE : la carte mise de côté ne sert qu'une fois", async () => {
  const { group, b, c, options, now } = swadeLeaderChange();
  await withNow(now, () => applyLeaderChange(group, options));
  group.system.leader = "c";
  await withNow(now + 10, () => applyLeaderChange(group, { [SNAPSHOT_KEY]: { from: "b", initiative: null, card: null } }));
  assert.equal(c.system.cardValue, null);
  assert.equal(b.system.cardValue, 14);
});

test("séquence SWADE : initiative absente de la mémoire → lastInitiative du groupe", async () => {
  resetCardMemory();
  const { group, b } = scene();
  group.initiative = null;
  group.system.lastInitiative = 9.2;
  group.system.leader = "b";
  await applyLeaderChange(group, { [SNAPSHOT_KEY]: { from: "a", initiative: null, card: { cardValue: 9, suitValue: 2, hasJoker: false, cardString: "9♦" } } });
  assert.equal(group.initiative, 9.2);
  assert.equal(b.initiative, 9.2);
});

test("seedCardMemory : un monde rechargé en plein combat retrouve les cartes des meneurs", async () => {
  resetCardMemory();
  const { combat, group, a, b } = scene();
  a.initiative = 7.3;
  seedCardMemory(combat);
  // SWADE efface puis change de meneur
  const t0 = Date.now();
  Object.assign(a.system, { cardValue: null, suitValue: null, cardString: "" });
  trackCard(a, { system: { cardValue: null } });
  group.initiative = null;
  group.system.leader = "b";
  await withNow(t0 + 10, () => applyLeaderChange(group, { [SNAPSHOT_KEY]: { from: "a", initiative: null, card: null } }));
  assert.equal(b.system.cardValue, 7);
  assert.equal(group.initiative, 7.3);
});

test("promoteNextLeader : carte déjà effacée sans instantané → mémoire du dernier meneur", async () => {
  resetCardMemory();
  const { group, a, b } = scene();
  a.initiative = 7.3;
  trackCard(a, { system: { cardValue: 7 } });
  Object.assign(a.system, { cardValue: null, suitValue: null, cardString: "" });
  group.initiative = null;
  a.defeated = true;
  await promoteNextLeader(a, { defeated: true }, {});
  assert.equal(group.system.leader, "b");
  assert.equal(b.system.cardValue, 7);
  assert.equal(group.initiative, 7.3);
});
