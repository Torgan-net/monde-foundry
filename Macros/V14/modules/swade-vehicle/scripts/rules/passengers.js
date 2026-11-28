/** Passagers et droits de vue. Règles pures. */

/** Niveaux de droits de Foundry (CONST.DOCUMENT_OWNERSHIP_LEVELS). */
export const INHERIT = -1;
export const OBSERVER = 2;

/**
 * Liste des passagers : [{ uuid, count }]. Accepte l'ancien format (UUID seuls, count 1).
 * Doublons et valeurs vides retirés ; count entier ≥ 1.
 */
export function normalizePassengers(list) {
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(list) ? list : []) {
    const uuid = typeof e === "string" ? e : e?.uuid;
    if (!uuid || typeof uuid !== "string" || seen.has(uuid)) continue;
    seen.add(uuid);
    const n = parseInt(typeof e === "string" ? 1 : e.count, 10);
    out.push({ uuid, count: Number.isFinite(n) && n >= 1 ? n : 1 });
  }
  return out;
}

/**
 * Charge en passagers : nommés (somme des nombres) + anonymes, comparée aux places.
 * Sans nombre d'anonymes enregistré (ancien véhicule), il est déduit du compteur « à bord » saisi avant.
 * @param {{uuid:string, count:number}[]} list
 * @param {{anonymous?:number, legacyValue?:number, max?:number}} o
 */
export function passengerLoad(list, { anonymous, legacyValue = 0, max = 0 } = {}) {
  const named = (list ?? []).reduce((t, p) => t + (Number(p.count) || 0), 0);
  const anon = Number.isFinite(Number(anonymous)) && anonymous !== null && anonymous !== undefined
    ? Math.max(0, Number(anonymous))
    : Math.max(0, (Number(legacyValue) || 0) - named);
  const total = named + anon;
  const places = Math.max(0, Number(max) || 0);
  return { named, anonymous: anon, total, max: places, over: places > 0 && total > places, free: places > 0 ? Math.max(0, places - total) : 0 };
}

/**
 * Droits de vue du véhicule pour les joueurs à bord.
 * Accorde Observateur à ceux qui ne voient pas la fiche, et rend leur droit d'avant à ceux qui sont descendus
 * (seulement si le droit vaut encore Observateur : un changement fait par le MJ n'est pas repris).
 * @param {{aboard: string[], ownership: Object<string, number>, granted: Object<string, number>}} s
 *   aboard : identifiants des joueurs à bord ; ownership : droits actuels du véhicule ;
 *   granted : droits accordés par le module, avec le droit d'avant.
 * @returns {{updates: Object<string, number>, granted: Object<string, number>}}
 */
export function viewerGrants({ aboard = [], ownership = {}, granted = {} }) {
  const level = (uid) => {
    const l = ownership[uid];
    return l === undefined || l === INHERIT ? (ownership.default ?? 0) : l;
  };
  const on = new Set(aboard);
  const updates = {};
  const next = {};
  for (const uid of on) {
    if (uid in granted) {
      if (ownership[uid] === OBSERVER) next[uid] = granted[uid];
      continue;
    }
    if (level(uid) >= OBSERVER) continue;
    updates[uid] = OBSERVER;
    next[uid] = ownership[uid] ?? INHERIT;
  }
  for (const [uid, prev] of Object.entries(granted)) {
    if (!on.has(uid) && ownership[uid] === OBSERVER) updates[uid] = prev;
  }
  return { updates, granted: next };
}
