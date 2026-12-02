/**
 * Tests d'intégration Quench (niveau 2) : meneur hors combat, carte du groupe.
 * Crée un acteur et un combat de test, puis les supprime.
 */
import { MODULE_ID } from "../../scripts/constants.js";

const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));

export function registerGroupStateQuenchTests(quench) {
  quench.registerBatch(
    `${MODULE_ID}.group-state`,
    (context) => {
      const { describe, it, assert, before, after } = context;

      describe("Meneur hors combat et carte du groupe", function () {
        this.timeout(15000);
        let actor, combat, group, ids;

        before(async () => {
          actor = await Actor.create({ name: "Meneur (test swade-tweaks)", type: "npc" });
          combat = await Combat.create({ scene: canvas.scene?.id ?? null });
          const created = await combat.createEmbeddedDocuments("Combatant", [
            { actorId: actor.id, name: "Ada (test)" },
            { actorId: actor.id, name: "Bran (test)" },
            { actorId: actor.id, name: "Cole (test)" }
          ]);
          ids = created.map((c) => c.id);
          [group] = await combat.createEmbeddedDocuments("CombatantGroup", [
            { name: "Groupe de combattants", system: { leader: ids[0] } }
          ]);
          for (const id of ids) await combat.combatants.get(id).update({ group: group.id });
          await combat.combatants.get(ids[0]).update({
            system: { suitValue: 3, cardValue: 7, hasJoker: false, cardString: "7♥" }
          });
          await group.update({ initiative: 7.3 });
          await wait();
        });

        after(async () => {
          await combat?.delete();
          await actor?.delete();
        });

        it("meneur hors combat : le suivant devient meneur avec la carte", async () => {
          await combat.combatants.get(ids[0]).update({ defeated: true });
          await wait(800);
          const g = combat.groups.get(group.id);
          assert.notEqual(g.system.leader, ids[0]);
          const leader = combat.combatants.get(g.system.leader);
          assert.equal(leader.system.cardValue, 7);
          assert.equal(leader.system.cardString, "7♥");
          assert.equal(g.initiative, 7.3);
        });

        it("changement de meneur à la SWADE (carte effacée d'abord) : la carte suit", async () => {
          const g = combat.groups.get(group.id);
          const from = combat.combatants.get(g.system.leader);
          const to = ids.map((id) => combat.combatants.get(id)).find((c) => c.id !== from.id && !c.defeated);
          if (!to) return; // plus de membre disponible
          const card = from.system.cardValue;
          // Séquence relevée dans SWADE 6.0.4
          await from.update({ initiative: null, system: { suitValue: null, cardValue: null, hasJoker: false, cardString: "", lastInitiative: 7.3 } });
          await g.update({ initiative: null, system: { lastInitiative: 7.3 } });
          await g.update({ system: { leader: to.id } });
          await wait(800);
          assert.equal(combat.combatants.get(to.id).system.cardValue, card);
          assert.equal(combat.groups.get(group.id).initiative, 7.3);
        });

        it("tous hors combat : le groupe est vaincu", async () => {
          for (const id of ids) await combat.combatants.get(id).update({ defeated: true });
          await wait(800);
          assert.isTrue(combat.groups.get(group.id).defeated);
        });
      });
    },
    { displayName: "SWADE Tweaks : groupes (meneur, carte)" }
  );
}
