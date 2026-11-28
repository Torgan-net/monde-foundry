/**
 * Faux objets Foundry pour les tests Node (niveau 1 bis).
 * Ne couvrent que ce que le module utilise.
 */

export const DEFAULT_ICON = "icons/environment/people/charge.webp";

/** Installe game, foundry, CONFIG, Hooks sur globalThis ; renvoie le journal des hooks */
export function installFoundryStubs({ isGM = true, settings = {} } = {}) {
  const hooks = { on: [], once: [], callAll: [] };

  globalThis.Hooks = {
    on: (name, fn) => hooks.on.push({ name, fn }),
    once: (name, fn) => hooks.once.push({ name, fn }),
    callAll: (name, ...args) => hooks.callAll.push({ name, args })
  };

  globalThis.foundry = {
    utils: {
      isEmpty: (o) => !o || Object.keys(o).length === 0,
      hasProperty: (obj, path) => {
        let cur = obj;
        for (const k of path.split(".")) {
          if (cur == null || !(k in Object(cur))) return false;
          cur = cur[k];
        }
        return true;
      }
    }
  };

  globalThis.CONFIG = { SWADE: { combat: { group: { icon: DEFAULT_ICON } } } };

  const modules = new Map([["swade-tweaks", { id: "swade-tweaks" }]]);
  globalThis.game = {
    user: { isGM },
    settings: {
      values: { "swade-tweaks.turnHooks": true, ...settings },
      registered: [],
      register(ns, key, data) { this.registered.push({ ns, key, data }); },
      get(ns, key) { return this.values[`${ns}.${key}`]; }
    },
    users: { activeGM: { isSelf: isGM } },
    modules,
    combats: []
  };

  return hooks;
}

/** Combattant factice */
export function makeCombatant({ id, name, img = null, tokenImg = null, actorImg = null, group = null }) {
  return {
    id,
    name,
    img,
    group,
    token: tokenImg ? { texture: { src: tokenImg } } : null,
    actor: actorImg ? { img: actorImg } : null
  };
}

/**
 * Combat factice contenant des combattants et des groupes.
 * Chaque groupe enregistre ses écritures dans group.writes.
 */
export function makeCombat({ combatants = [], groups = [] }) {
  const combat = {
    combatants: new Map(),
    groups: new Map()
  };
  for (const c of combatants) {
    c.parent = combat;
    combat.combatants.set(c.id, c);
  }
  for (const g of groups) {
    const group = {
      id: g.id,
      name: g.name,
      img: g.img ?? DEFAULT_ICON,
      system: { leader: g.leader ?? null },
      parent: combat,
      writes: [],
      async update(changes, options) {
        this.writes.push({ changes, options });
        Object.assign(this, changes);
        return this;
      }
    };
    combat.groups.set(group.id, group);
  }
  // Les Collections Foundry sont itérables sur leurs valeurs
  combat.groups[Symbol.iterator] = function* () { yield* combat.groups.values(); };
  return combat;
}

/**
 * Combat lancé, avec ordre de tour et position du curseur.
 * Chaque écriture sur le combat est enregistrée dans combat.writes.
 */
export function makeStartedCombat({ combatants = [], groups = [], order, turn = 0, started = true }) {
  const combat = makeCombat({ combatants, groups });
  combat.started = started;
  combat.turn = turn;
  combat.turns = (order ?? combatants.map((c) => c.id)).map((id) => combat.combatants.get(id));
  combat.writes = [];
  combat.update = async function (changes, options) {
    this.writes.push({ changes, options });
    Object.assign(this, changes);
    return this;
  };
  return combat;
}

/** Élément du suivi de combat factice : ligne de combattant ou en-tête de groupe */
export function makeRow({ combatantId = null, groupId = null, nestedGroupId = null } = {}) {
  const row = {
    dataset: {
      ...(combatantId ? { combatantId } : {}),
      ...(groupId ? { groupId } : {})
    },
    closest(selector) {
      if (selector === "[data-combatant-id]") return combatantId ? row : null;
      if (selector === "[data-group-id]") return groupId ? row : null;
      return null;
    },
    querySelector(selector) {
      if (selector === "[data-group-id]" && nestedGroupId) return { dataset: { groupId: nestedGroupId } };
      return null;
    }
  };
  return row;
}
