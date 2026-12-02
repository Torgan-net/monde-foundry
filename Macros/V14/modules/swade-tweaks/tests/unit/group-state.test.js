import { test } from "node:test";
import assert from "node:assert/strict";
import {
  nextLeaderId, extractCard, computeCardTransfer, groupDisplay, CLEARED_CARD
} from "../../scripts/rules/group-state.js";

/* ---------- nextLeaderId ---------- */

const defeatedIn = (...ids) => (id) => ids.includes(id);

test("nextLeaderId : membre suivant dans l'ordre", () => {
  assert.equal(nextLeaderId(["a", "b", "c"], "a", defeatedIn("a")), "b");
});

test("nextLeaderId : saute les membres hors combat", () => {
  assert.equal(nextLeaderId(["a", "b", "c"], "a", defeatedIn("a", "b")), "c");
});

test("nextLeaderId : repart du début après le dernier", () => {
  assert.equal(nextLeaderId(["a", "b", "c"], "c", defeatedIn("c")), "a");
});

test("nextLeaderId : tous hors combat → null", () => {
  assert.equal(nextLeaderId(["a", "b"], "a", defeatedIn("a", "b")), null);
});

test("nextLeaderId : meneur absent de l'ordre → premier actif", () => {
  assert.equal(nextLeaderId(["b", "c"], "x", defeatedIn("b")), "c");
});

test("nextLeaderId : seul membre → null", () => {
  assert.equal(nextLeaderId(["a"], "a", defeatedIn("a")), null);
});

/* ---------- extractCard ---------- */

const card = { suitValue: 3, cardValue: 7, hasJoker: false, cardString: "7♥", jokerBenniesGiven: false, turnLost: false, firstRound: 0 };
const empty = { suitValue: null, cardValue: null, hasJoker: false, cardString: "", jokerBenniesGiven: false, turnLost: false, firstRound: 0 };

test("extractCard : renvoie les champs de carte", () => {
  assert.deepEqual(extractCard(card), { suitValue: 3, cardValue: 7, hasJoker: false, cardString: "7♥", jokerBenniesGiven: false });
});

test("extractCard : pas de carte → null", () => {
  assert.equal(extractCard(empty), null);
  assert.equal(extractCard(null), null);
});

test("extractCard : roundHeld repris s'il existe", () => {
  assert.equal(extractCard({ ...card, roundHeld: 2 }).roundHeld, 2);
});

/* ---------- computeCardTransfer ---------- */

test("computeCardTransfer : la carte passe au nouveau meneur, l'ancien redevient suiveur", () => {
  const t = computeCardTransfer(extractCard(card), empty);
  assert.deepEqual(t.toNew, extractCard(card));
  assert.deepEqual(t.toOld, CLEARED_CARD);
});

test("computeCardTransfer : le nouveau meneur a déjà une carte → rien", () => {
  assert.equal(computeCardTransfer(extractCard(card), { ...card, cardValue: 12 }), null);
});

test("computeCardTransfer : aucune carte à transmettre → rien", () => {
  assert.equal(computeCardTransfer(null, empty), null);
});

test("CLEARED_CARD : état d'un suiveur SWADE", () => {
  assert.deepEqual(CLEARED_CARD, { suitValue: null, cardValue: null, hasJoker: false, cardString: "" });
});

/* ---------- groupDisplay ---------- */

test("groupDisplay : groupe caché, joueur → retiré", () => {
  assert.deepEqual(groupDisplay({ hidden: true, defeated: false }, false), { remove: true, defeated: false });
});

test("groupDisplay : groupe caché, MJ → conservé (SWADE le grise déjà)", () => {
  assert.deepEqual(groupDisplay({ hidden: true, defeated: false }, true), { remove: false, defeated: false });
});

test("groupDisplay : groupe vaincu → marqué", () => {
  assert.deepEqual(groupDisplay({ hidden: false, defeated: true }, false), { remove: false, defeated: true });
});

test("groupDisplay : groupe sans membres (vide) → ni retiré ni marqué", () => {
  assert.deepEqual(groupDisplay({ hidden: true, defeated: true, empty: true }, false), { remove: false, defeated: false });
});
