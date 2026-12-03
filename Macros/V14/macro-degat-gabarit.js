/**
 * Application sur gabarit — dégâts ou jet de résistance (états) sur plusieurs jetons
 * SWADE 6.x · Foundry VTT v14 · macro de type « Script » (à exécuter par le MJ)
 *
 * 1. Sélectionner les jetons touchés par le gabarit (ou une région).
 * 2. Lancer la macro : nature des dégâts, formule, PA, case « Appliquer directement ».
 * 3. Un jet de dégâts est fait pour CHAQUE jeton, avec la formule telle que saisie (ajouter « x » pour faire exploser les dés).
 *    - Case cochée : Secoué / Blessures appliqués d'office.
 *    - Case décochée : validation jeton par jeton (Appliquer, Encaisser avec un Jeton, Ignorer).
 */
(async () => {
  const VERSION = "0.1.0";
  const STORE_KEY = "swade-explosion-degats";
  const { DialogV2 } = foundry.applications.api;

  // <rules> — règles pures, sans accès à Foundry (testées en Node)
  /**
   * Résout un jet de dégâts contre une Résistance.
   * Déjà Secoué + simple résultat Secoué (sans Prouesse) = 1 Blessure, sauf capacité
   * spéciale (noSecondShakenWound). Avec Prouesse(s) : une Blessure par Prouesse, rien de plus.
   */
  const ruleDamage = ({ total, toughness, armor = 0, pa = 0, shaken = false, noSecondShakenWound = false }) => {
    const ignored = Math.min(Math.max(armor, 0), Math.max(pa, 0));
    const target = toughness - ignored;
    const diff = total - target;
    if (diff < 0) return { target, ignored, hit: false, raises: 0, wounds: 0, shaken: false, clearShaken: false };
    const raises = Math.floor(diff / 4);
    const wounds = raises > 0 ? raises : shaken && !noSecondShakenWound ? 1 : 0;
    return { target, ignored, hit: true, raises, wounds, shaken: true, clearShaken: false };
  };

  /**
   * Le rectangle du jeton touche-t-il la forme (région), même d'un seul pixel ?
   * `test(x, y)` dit si un point est dans la forme (trous compris) ; `bounds` est le rectangle englobant de la forme.
   * Balayage grossier d'abord (sortie rapide), puis au pixel près (pas élargi pour les très grands jetons).
   */
  const ruleTouches = ({ rect, bounds, test, maxSamples = 160000 }) => {
    const x0 = Math.max(rect.x, bounds.x);
    const y0 = Math.max(rect.y, bounds.y);
    const x1 = Math.min(rect.x + rect.width, bounds.x + bounds.width);
    const y1 = Math.min(rect.y + rect.height, bounds.y + bounds.height);
    if (x1 <= x0 || y1 <= y0) return false;
    const scan = (step) => {
      for (let y = y0 + step / 2; y < y1; y += step) {
        for (let x = x0 + step / 2; x < x1; x += step) if (test(x, y)) return true;
      }
      return false;
    };
    const coarse = Math.max(2, Math.round(Math.min(x1 - x0, y1 - y0) / 6));
    if (scan(coarse)) return true;
    const fine = Math.max(1, Math.ceil(Math.sqrt(((x1 - x0) * (y1 - y0)) / maxSamples)));
    return fine < coarse ? scan(fine) : false;
  };

  /**
   * Capacité qui empêche le second état Secoué de causer une Blessure (Hardy, Undead).
   * Repérée par l'identifiant SWADE (swid) parmi les capacités et atouts de la fiche : indépendant de la langue.
   * Renvoie le nom (affiché) de la capacité trouvée, ou null.
   */
  const NO_SECOND_WOUND_SWIDS = ["hardy", "undead"];
  const ruleNoSecondWoundAbility = (items) => {
    const found = items.find((i) => ["ability", "edge"].includes(i.type) && NO_SECOND_WOUND_SWIDS.includes(i.system?.swid));
    return found ? found.name : null;
  };

  /**
   * Jet de résistance : le seuil (jet de l'attaquant) contre le jet du jeton.
   * Égalité = le jeton résiste ; seuil ≥ jet + 4 = Prouesse du seuil.
   * Renvoie "none" | "success" | "raise".
   */
  const ruleResist = ({ threshold, total }) => {
    const diff = threshold - total;
    if (diff <= 0) return "none";
    return diff >= 4 ? "raise" : "success";
  };

  /** États à appliquer selon le niveau : la Prouesse s'ajoute au Succès (sans doublon). */
  const ruleResistStates = (level, succ, raise) =>
    level === "raise" ? [...new Set([...succ, ...raise])] : level === "success" ? [...succ] : [];

  /** Encaissement : chaque succès et chaque Prouesse (tranche de 4) retire une Blessure. */
  const ruleSoak = (soakTotal, wounds) => {
    const removed = Math.min(wounds, Math.max(0, Math.floor(soakTotal / 4)));
    return { removed, remaining: wounds - removed };
  };

  /** Hors de combat : Extra dès la première Blessure, Joker au-delà de son maximum. */
  const ruleIncapacitated = ({ current, add, max, isWildcard }) =>
    add > 0 && (isWildcard ? current + add > max : true);
  // </rules>

  // ---------- utilitaires ----------
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  const loadPrefs = () => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}"); } catch { return {}; }
  };
  const savePrefs = (p) => {
    // Formule, PA et seuil ne sont pas mémorisés : ces champs démarrent toujours vides (valeur d'exemple en grisé).
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...p, formula: "", pa: "", threshold: "" })); } catch { /* sans importance */ }
  };

  const isWildcard = (a) => a.isWildcard ?? a.system?.wildcard ?? a.type === "character";
  const isShaken = (a) => Boolean(a.system?.status?.isShaken ?? a.statuses?.has?.("shaken"));
  const woundsOf = (a) => ({ value: Number(a.system?.wounds?.value ?? 0), max: Number(a.system?.wounds?.max ?? 0) });

  const sysSetting = (key) => {
    try { return game.settings.get("swade", key); } catch { return undefined; }
  };
  const gmUser = () => game.users.find((u) => u.isGM && u.active) ?? game.users.find((u) => u.isGM);

  /**
   * Source des Jetons pour encaisser (même logique que SWADE Tools) :
   * Joker avec Jetons propres → les siens ; PNJ sans Jeton → réserve du MJ.
   * Avec « choix difficiles », seuls les PJ utilisent leurs propres Jetons.
   */
  const bennySource = (a) => {
    if (!isWildcard(a)) return { count: 0, gm: false };
    let own = 0;
    if (!sysSetting("hardChoices") || a.type === "character") own = Number(a.system?.bennies?.value ?? 0);
    if (own <= 0 && a.type === "npc") return { count: Number(gmUser()?.bennies ?? 0), gm: true };
    return { count: own, gm: false };
  };
  const bennyCount = (a) => bennySource(a).count;

  /** Animation du Jeton (Dice So Nice), comme SWADE Tools : seulement si le réglage SWADE « animation de Jeton » est actif. */
  const bennyAnimation = async () => {
    try {
      if (game.dice3d && game.user.getFlag("swade", "dsnShowBennyAnimation")) {
        const benny = await new Roll("1dB").roll();
        game.dice3d.showForRoll(benny, game.user, true, null, false);
      }
    } catch (err) {
      console.warn("Gabarit | animation du Jeton impossible", err);
    }
  };

  /** Dépense un Jeton ; renvoie true si c'est fait. */
  const spendBenny = async (a) => {
    const src = bennySource(a);
    if (src.count <= 0) return false;
    if (src.gm) await gmUser().update({ "flags.swade.bennies": src.count - 1 });
    else {
      await a.update({ "system.bennies.value": src.count - 1 });
      if (sysSetting("hardChoices")) game.swade?.sockets?.giveBenny?.([gmUser().id]); // règle « choix difficiles » : le MJ en reçoit un
    }
    bennyAnimation();
    return true;
  };

  const hasStatus = (actor, id) => Boolean(actor.effects?.some((e) => e.statuses?.has?.(id)));
  const setStatus = async (actor, id, active) => {
    if (hasStatus(actor, id) === active) return;
    try {
      if (CONFIG.statusEffects?.some?.((s) => s.id === id) && actor.toggleStatusEffect) {
        await actor.toggleStatusEffect(id, { active });
      } else if (id === "shaken") {
        await actor.update({ "system.status.isShaken": active });
      } else if (id === "incapacitated") {
        await actor.update({ "system.status.isIncapacitated": active });
      }
    } catch (err) {
      // Le système SWADE pose lui-même certains états (ex. Hors de combat quand les Blessures dépassent le maximum) :
      // si l'effet existe déjà (ou a déjà disparu), c'est le résultat voulu.
      if (/already exists|does not exist/i.test(String(err?.message ?? err))) return;
      throw err;
    }
  };

  /** Applique Secoué et Blessures. Renvoie un texte de compte rendu. */
  const applyOutcome = async (actor, out) => {
    const notes = [];
    const { value, max } = woundsOf(actor);
    const wild = isWildcard(actor);
    if (out.wounds > 0) {
      await actor.update({ "system.wounds.value": value + out.wounds });
      await new Promise((resolve) => setTimeout(resolve, 200)); // le système peut poser Hors de combat de lui-même
      notes.push(plural(out.wounds, "Blessure", "Blessures"));
      if (ruleIncapacitated({ current: value, add: out.wounds, max, isWildcard: wild })) {
        await setStatus(actor, "incapacitated", true);
        notes.push("Hors de combat");
      }
    }
    if (out.clearShaken) {
      if (isShaken(actor)) {
        await setStatus(actor, "shaken", false);
        notes.unshift("Secoué retiré (Blessures encaissées)");
      }
    } else if (out.shaken && !isShaken(actor)) {
      await setStatus(actor, "shaken", true);
      notes.unshift("Secoué");
    } else if (out.shaken) {
      notes.unshift("Secoué (déjà)");
    }
    return notes.join(", ") || "Aucun effet";
  };

  const describe = (out) => {
    if (!out.hit) return "Aucun effet";
    if (out.clearShaken) return "Blessures encaissées : plus Secoué";
    const parts = [];
    parts.push("Secoué");
    if (out.wounds) parts.push(plural(out.wounds, "Blessure", "Blessures"));
    return parts.join(" + ");
  };

  // ---------- sélection ----------
  if (!game.user.isGM) return ui.notifications.warn("Gabarit : macro réservée au MJ.");
  // Régions sélectionnées (couche Régions) : par la couche, et par l'état « contrôlé » des objets
  const regions = [
    ...new Set([...(canvas.regions?.controlled ?? []), ...(canvas.regions?.placeables ?? []).filter((r) => r.controlled)]),
  ];
  const regionName = (r) => r.document?.name || "Région";
  let regionError = null;
  /**
   * Jeton qui touche la région, même d'un pixel (rectangle du jeton, à l'élévation du jeton).
   * Foundry v14 : testPoint reçoit un point avec son élévation ({ x, y, elevation }) ; on passe aussi l'élévation
   * en second argument pour les versions antérieures. Les jetons que Foundry juge déjà « dans » la région sont retenus d'office.
   */
  const tokenTouchesRegion = (token, region) => {
    const doc = region.document ?? region;
    if (doc.tokens?.has?.(token.document)) return true;
    const elevation = token.document?.elevation ?? 0;
    try {
      return ruleTouches({
        rect: token.bounds,
        bounds: doc.bounds ?? region.bounds,
        test: (x, y) => doc.testPoint({ x, y, elevation }, elevation),
      });
    } catch (err) {
      regionError = err;
      console.error("Gabarit | test de région impossible", err);
      return false;
    }
  };
  const regionTokens = regions.length
    ? canvas.tokens.placeables.filter((t) => regions.some((r) => tokenTouchesRegion(t, r)))
    : [];
  // Jetons sélectionnés + jetons des régions sélectionnées, sans doublon
  const selected = [...new Map([...canvas.tokens.controlled, ...regionTokens].map((t) => [t.id, t])).values()];
  const tokens = selected.filter((t) => t.actor);
  const noActor = selected.filter((t) => !t.actor);
  if (!tokens.length) {
    return ui.notifications.warn(
      regions.length
        ? `Gabarit : ${plural(regions.length, "région sélectionnée", "régions sélectionnées")} (${regions.map(regionName).join(", ")}), mais aucun jeton ne la touche${regionError ? ` (erreur : ${regionError.message})` : ""}.`
        : "Gabarit : sélectionne des jetons, ou une région (couche Régions) contenant des jetons.",
    );
  }
  const regionInfo = regions.length
    ? `${regions.map(regionName).join(", ")} : ${plural(regionTokens.length, "jeton touché", "jetons touchés")}`
    : "";

  // ---------- paramètres ----------
  const ATTRS = { spirit: "Âme", smarts: "Intellect", vigor: "Vigueur", agility: "Agilité", strength: "Force" };

  /** États disponibles (ceux de CONFIG.statusEffects), les états SWADE courants en tête. */
  const statusList = () => {
    const common = ["shaken", "distracted", "vulnerable", "stunned", "entangled", "bound", "incapacitated"];
    const list = (CONFIG.statusEffects ?? [])
      .filter((st) => st?.id)
      .map((st) => ({ id: st.id, label: game.i18n.localize(st.name ?? st.label ?? st.id), img: st.img ?? st.icon ?? "" }));
    const rank = (id) => (common.includes(id) ? common.indexOf(id) : 99);
    return list.sort((x, y) => rank(x.id) - rank(y.id) || x.label.localeCompare(y.label, "fr"));
  };
  const STATUSES = statusList();
  const statusLabel = (id) => STATUSES.find((st) => st.id === id)?.label ?? id;
  // Styles posés directement sur les éléments : le thème du système écrase les feuilles de style et les images.
  const ICON = "width:20px !important;height:20px !important;max-width:20px !important;border:none;flex:none;";
  const AVATAR = "width:48px !important;height:48px !important;max-width:48px !important;object-fit:contain;border:none;flex:none;";
  const GRID = "display:grid;grid-template-columns:170px 1fr;gap:6px 10px;align-items:center;";
  const statusTable = (succ = [], raise = []) => `
    <div style="max-height:230px;overflow:auto;border:1px solid #8886;border-radius:4px;">
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr>
          <th style="text-align:left;padding:2px 6px;">État</th>
          <th style="width:80px;" title="Le seuil l'emporte">Succès</th>
          <th style="width:80px;" title="Le seuil l'emporte d'au moins 4 : ces états s'ajoutent à ceux du Succès">+ Prouesse</th>
        </tr></thead>
        <tbody>${STATUSES.map(
          (st) => `<tr>
            <td style="padding:2px 6px;"><span style="display:inline-flex;align-items:center;gap:6px;">
              ${st.img ? `<img src="${esc(st.img)}" style="${ICON}">` : ""}${esc(st.label)}</span></td>
            <td style="text-align:center;"><input type="checkbox" name="succ" value="${esc(st.id)}" ${succ.includes(st.id) ? "checked" : ""}></td>
            <td style="text-align:center;"><input type="checkbox" name="raise" value="${esc(st.id)}" ${raise.includes(st.id) ? "checked" : ""}></td>
          </tr>`,
        ).join("")}</tbody>
      </table>
    </div>`;

  const prefs = loadPrefs();
  const mode = prefs.mode === "resist" ? "resist" : "damage";
  const params = await DialogV2.prompt({
    window: { title: `Application sur gabarit (${plural(tokens.length, "jeton", "jetons")})` },
    position: { width: 520 },
    content: `
      <p style="margin:0 0 8px;opacity:.85;font-size:.95em;">
        ${regionInfo ? `<strong>Région :</strong> ${esc(regionInfo)}.<br>` : ""}
        <strong>${plural(tokens.length, "jeton ciblé", "jetons ciblés")} :</strong>
        ${esc(tokens.slice(0, 12).map((t) => t.name).join(", "))}${tokens.length > 12 ? ` … (+${tokens.length - 12})` : ""}
      </p>
      <div style="${GRID}margin-bottom:10px;">
        <label>Effet</label>
        <div style="display:flex;gap:18px;">
          <label style="display:inline-flex;align-items:center;gap:4px;"><input type="radio" name="mode" value="damage" ${mode === "damage" ? "checked" : ""}> Dégâts</label>
          <label style="display:inline-flex;align-items:center;gap:4px;"><input type="radio" name="mode" value="resist" ${mode === "resist" ? "checked" : ""}> Jet de résistance (états)</label>
        </div>
        <label>Nature</label>
        <input type="text" name="nature" value="${esc(prefs.nature ?? "")}" placeholder="feu, souffle, flash aveuglant…" autofocus>
        <label>Appliquer directement</label>
        <div><input type="checkbox" name="auto" ${prefs.auto ? "checked" : ""}></div>
      </div>

      <fieldset class="swx-dmg" style="margin:0 0 6px;padding:6px 10px;">
        <legend>Dégâts</legend>
        <div style="${GRID}">
          <label>Formule</label>
          <input type="text" name="formula" value="" placeholder="3d6x">
          <label>PA</label>
          <input type="number" name="pa" value="" placeholder="0" min="0" step="1">
        </div>
      </fieldset>

      <fieldset class="swx-res" style="margin:0 0 6px;padding:6px 10px;">
        <legend>Jet de résistance</legend>
        <div style="${GRID}margin-bottom:8px;">
          <label>Seuil (jet de l'attaquant)</label>
          <input type="number" name="threshold" value="" placeholder="8" step="1">
          <label>Jet de contre</label>
          <select name="attr">${Object.entries(ATTRS).map(([k, v]) => `<option value="${k}" ${(prefs.attr ?? "spirit") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        </div>
        ${statusTable(prefs.succ ?? ["shaken"], prefs.raise ?? [])}
      </fieldset>`,
    ok: {
      label: "Lancer",
      icon: "fa-solid fa-burst",
      callback: (event, button) => {
        const f = button.form.elements;
        const checked = (name) => [...button.form.querySelectorAll(`input[name=${name}]:checked`)].map((el) => el.value);
        return {
          mode: button.form.querySelector("input[name=mode]:checked")?.value ?? "damage",
          nature: f.nature.value.trim(),
          formula: f.formula.value.trim(),
          pa: Math.max(0, Number.parseInt(f.pa.value, 10) || 0),
          auto: f.auto.checked,
          threshold: Number.parseInt(f.threshold.value, 10),
          attr: f.attr.value,
          succ: checked("succ"),
          raise: checked("raise"),
        };
      },
    },
    render: (event, dialog) => {
      try {
        const root = dialog.element;
        const sync = () => {
          const m = root.querySelector("input[name=mode]:checked")?.value;
          root.querySelector(".swx-dmg").style.display = m === "resist" ? "none" : "";
          root.querySelector(".swx-res").style.display = m === "resist" ? "" : "none";
          dialog.setPosition?.({ height: "auto" });
        };
        root.querySelectorAll("input[name=mode]").forEach((el) => el.addEventListener("change", sync));
        sync();
      } catch (err) {
        console.warn("Gabarit | bascule d'affichage impossible, les deux sections restent visibles", err);
      }
    },
    rejectClose: false,
  });
  if (!params) return;

  const nature = params.nature || "gabarit";

  /** État d'un acteur après traitement : Blessures et états actifs. */
  const afterText = (actor) => {
    const { value, max } = woundsOf(actor);
    const states = [...(actor.statuses ?? [])].map(statusLabel);
    return [`Blessures ${value}${max ? `/${max}` : ""}`, ...states].join(", ");
  };

  /** Récapitulatif dans le chat : une ligne par jeton sélectionné, sans exception. */
  const postSummary = async ({ title, subtitle, cols, results }) => {
    const all = [...results, ...noActor.map((t) => ({ name: t.name, line: "aucun acteur lié (ignoré)" }))];
    const rows = all
      .map((r) => {
        const color = r.error ? "#c0392b" : "#8886";
        const figures = r.total !== undefined && r.total !== null ? `${cols[0]} ${r.total} · ${cols[1]} ${r.target ?? "–"}` : "";
        return `<div style="margin-top:6px;padding:2px 8px;border-left:3px solid ${color};">
          <strong>${esc(r.name)}</strong>${figures ? ` <span style="opacity:.75;">${esc(figures)}</span>` : ""}<br>
          ${esc(r.line)}${r.after ? `<br><span style="opacity:.75;">Après : ${esc(r.after)}</span>` : ""}
        </div>`;
      })
      .join("");
    const errors = all.filter((r) => r.error).length;
    console.log("Gabarit | récapitulatif", all);
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ alias: "Gabarit" }),
      content: `
        <div class="swade-gabarit">
          <strong>${esc(title)}</strong> <span style="opacity:.7">(${esc(subtitle)})</span><br>
          ${regionInfo ? `<span style="opacity:.8">Région : ${esc(regionInfo)}</span><br>` : ""}
          <span style="opacity:.8">${plural(selected.length, "jeton ciblé", "jetons ciblés")} · ${plural(all.length, "ligne", "lignes")} ci-dessous${errors ? ` · ${plural(errors, "erreur", "erreurs")}` : ""}</span>
          ${rows}
        </div>`,
    });
  };

  // ---------- mode « jet de résistance » ----------
  if (params.mode === "resist") {
    if (!Number.isFinite(params.threshold)) return ui.notifications.warn("Gabarit : seuil manquant.");
    if (!params.succ.length && !params.raise.length) return ui.notifications.warn("Gabarit : choisis au moins un état à appliquer.");
    savePrefs(params);

    const attrLabel = ATTRS[params.attr] ?? params.attr;
    const levelStates = (level) => ruleResistStates(level, params.succ, params.raise);
    const levelLabel = { none: "Résiste", success: "Succès du seuil", raise: "Prouesse du seuil" };
    const statesText = (ids) => ids.map(statusLabel).join(", ");

    /** Jet de contre natif SWADE. Renvoie le total, ou null si annulé. */
    const resistRoll = async (actor) => {
      try {
        const r = await actor.rollAttribute(params.attr, { flavour: `Résister (${nature}) — seuil ${params.threshold}` });
        return r ? r.total : null;
      } catch (err) {
        console.error("Gabarit | rollAttribute a échoué", err);
        ui.notifications.error("Gabarit : le jet de résistance a échoué (voir la console).");
        return null;
      }
    };

    const applyStates = async (actor, ids) => {
      const notes = [];
      for (const id of ids) {
        const had = actor.effects?.some((e) => e.statuses?.has?.(id));
        await setStatus(actor, id, true);
        notes.push(had ? `${statusLabel(id)} (déjà)` : statusLabel(id));
      }
      return notes.join(", ") || "Aucun effet";
    };

    const askResist = async ({ token, actor, total, level, index, count }) => {
      const ids = levelStates(level);
      const src = bennySource(actor);
      const buttons = [
        {
          action: "apply",
          label: ids.length ? `Appliquer (${statesText(ids)})` : "Appliquer (aucun effet)",
          icon: "fa-solid fa-check",
          default: true,
          callback: () => "apply",
        },
      ];
      if (src.count > 0) {
        buttons.push({
          action: "retry",
          label: `Relancer avec un Jeton${src.gm ? " du MJ" : ""}`,
          icon: "fa-solid fa-rotate",
          callback: () => "retry",
        });
      }
      buttons.push(
        { action: "skip", label: "Ignorer", icon: "fa-solid fa-forward", callback: () => "skip" },
        { action: "stop", label: "Arrêter", icon: "fa-solid fa-stop", callback: () => "stop" },
      );
      const content = `
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;">
          <img src="${esc(token.document.texture.src)}" style="${AVATAR}">
          <div><strong>${esc(token.name)}</strong><br><span style="opacity:.75">${index}/${count} · ${esc(nature)}</span></div>
        </div>
        <table style="width:100%;">
          <tr><td>Jet : ${esc(attrLabel)}</td><td><strong>${total}</strong></td></tr>
          <tr><td>Seuil</td><td>${params.threshold}</td></tr>
          <tr><td>Résultat</td><td><strong>${levelLabel[level]}</strong>${ids.length ? ` : ${esc(statesText(ids))}` : ""}</td></tr>
        </table>`;
      const answer = await DialogV2.wait({
        window: { title: `Résistance — ${token.name}` },
        position: { width: 560 },
        content,
        buttons,
        rejectClose: false,
      });
      return answer ?? "stop";
    };

    const results = [];
    let stopped = false;
    for (const [i, token] of tokens.entries()) {
      try {
      const actor = token.actor;
      if (stopped) { results.push({ name: token.name, line: "non traité" }); continue; }
      if (actor.type === "vehicle") { results.push({ name: token.name, line: "véhicule ignoré" }); continue; }

      let total = await resistRoll(actor);
      if (total === null) { results.push({ name: token.name, line: "jet annulé" }); continue; }
      let level = ruleResist({ threshold: params.threshold, total });
      let line;

      if (params.auto) {
        const ids = levelStates(level);
        line = `${levelLabel[level]}${ids.length ? ` : ${await applyStates(actor, ids)}` : ""}`;
      } else {
        while (true) {
          const choice = await askResist({ token, actor, total, level, index: i + 1, count: tokens.length });
          if (choice === "apply") {
            const ids = levelStates(level);
            line = `${levelLabel[level]}${ids.length ? ` : ${await applyStates(actor, ids)}` : ""}`;
            break;
          }
          if (choice === "retry") {
            const t = await resistRoll(actor);
            if (t === null) continue;
            if (!(await spendBenny(actor))) ui.notifications.warn("Gabarit : le Jeton n'a pas pu être déduit.");
            total = t;
            level = ruleResist({ threshold: params.threshold, total });
            continue;
          }
          if (choice === "skip") { line = "ignoré (rien appliqué)"; break; }
          stopped = true;
          line = "non traité";
          break;
        }
      }
      results.push({ name: token.name, total, target: params.threshold, line, after: afterText(actor) });
      } catch (err) {
        console.error(`Gabarit | erreur sur ${token.name}`, err);
        results.push({ name: token.name, line: `erreur : ${err.message} (une partie a pu être appliquée, voir ci-dessous)`, error: true, after: token.actor ? afterText(token.actor) : "" });
      }
    }
    await postSummary({
      title: `Gabarit — ${nature}`,
      subtitle: `${attrLabel} contre seuil ${params.threshold}`,
      cols: [attrLabel, "Seuil"],
      results,
    });
    return;
  }

  // ---------- mode « dégâts » ----------
  if (!params.formula) return ui.notifications.warn("Gabarit : formule de dégâts vide.");
  const rollFormula = params.formula;
  if (!Roll.validate(rollFormula)) return ui.notifications.error(`Gabarit : formule invalide (${params.formula}).`);
  savePrefs(params);

  // ---------- fenêtre de validation d'un jeton (sur le modèle de la macro du compendium SWADE) ----------
  const intro = (out) => {
    if (out.clearShaken) return "n'a plus aucune Blessure à subir et n'est plus Secoué";
    if (out.wounds > 0) return `est sur le point de subir ${plural(out.wounds, "Blessure", "Blessures")}`;
    if (out.hit) return "est sur le point d'être Secoué";
    return "ne subit aucun effet";
  };
  const applyLabel = (out) => {
    if (out.wounds > 0) return `Subit ${plural(out.wounds, "Blessure", "Blessures")}`;
    if (out.clearShaken) return "Appliquer (plus Secoué)";
    return out.hit ? "Appliquer (Secoué)" : "Appliquer (aucun effet)";
  };

  const askToken = async ({ token, actor, out, damage, pa, formula, soakedLine, noSecond, ability, freeSoakUsed, index, count }) => {
    const { value, max } = woundsOf(actor);
    const src = bennySource(actor);
    const canSoak = out.wounds > 0 && src.count > 0;
    const canFree = out.wounds > 0 && !freeSoakUsed;
    const num = (el, fallback) => {
      const n = Number.parseInt(el?.value, 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const reply = (choice, button) => {
      const el = button.form?.elements;
      return {
        choice,
        damage: num(el?.damage, damage),
        pa: Math.max(0, num(el?.pa, pa)),
        noSecond: el?.noSecond?.checked ?? noSecond,
      };
    };
    const buttons = [
      { action: "adjust", label: "Ajuster les dégâts", icon: "fa-solid fa-sliders", callback: (e, b) => reply("adjust", b) },
      { action: "apply", label: applyLabel(out), icon: "fa-solid fa-check", default: true, callback: (e, b) => reply("apply", b) },
    ];
    if (canSoak) {
      buttons.push({
        action: "soak",
        label: `Utiliser un Jeton${src.gm ? " du MJ" : ""} pour faire un encaissement`,
        icon: "fa-solid fa-shield-heart",
        callback: (e, b) => reply("soak", b),
      });
    }
    if (canFree) {
      buttons.push({ action: "free", label: "Encaissement gratuit", icon: "fa-solid fa-heart-pulse", callback: (e, b) => reply("free", b) });
    }
    buttons.push(
      { action: "skip", label: "Ignorer", icon: "fa-solid fa-forward", callback: (e, b) => reply("skip", b) },
      { action: "stop", label: "Arrêter", icon: "fa-solid fa-stop", callback: (e, b) => reply("stop", b) },
    );
    const content = `
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;">
        <img src="${esc(token.document.texture.src)}" style="${AVATAR}">
        <div>
          <strong>${esc(token.name)}</strong> ${esc(intro(out))}.<br>
          <span style="opacity:.75">${index}/${count} · ${esc(nature)} (${esc(formula)})</span>
        </div>
      </div>
      <fieldset style="margin-bottom:6px;">
        <legend>Ajustement des dégâts pour ${esc(token.name)}</legend>
        <div style="display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;">
          <label><strong>Dégâts</strong></label>
          <input type="number" name="damage" value="${damage}" step="1">
          <label><strong>PA</strong></label>
          <input type="number" name="pa" value="${pa}" min="0" step="1">
        </div>
      </fieldset>
      <table style="width:100%;">
        <tr><td>Résistance visée</td><td>${out.target}${out.ignored ? ` <span style="opacity:.7">(${out.ignored} d'armure ignoré)</span>` : ""}</td></tr>
        <tr><td>Blessures actuelles</td><td>${value}${max ? ` / ${max}` : ""}${isShaken(actor) ? " <span style=\"opacity:.7\">· déjà Secoué</span>" : ""}</td></tr>
        ${isShaken(actor) ? `<tr><td>${ability ? `Capacité : ${esc(ability)}` : "Capacité spéciale"}</td><td><label><input type="checkbox" name="noSecond" ${noSecond ? "checked" : ""}> 2e Secoué sans Blessure</label></td></tr>` : ""}
        ${soakedLine ? `<tr><td>Encaissement</td><td>${esc(soakedLine)}</td></tr>` : ""}
      </table>`;
    const answer = await DialogV2.wait({
      window: { title: `Jet d'encaissement pour ${token.name} ?` },
      position: { width: 720 },
      content,
      buttons,
      rejectClose: false,
    });
    return answer ?? { choice: "stop", damage, pa, noSecond };
  };

  /** Bonus à l'encaissement (même liste que SWADE Tools). */
  const soakMods = (actor) => {
    const mods = [];
    const bonus = Number(actor.system?.attributes?.vigor?.soakBonus ?? 0);
    if (bonus) mods.push({ label: "Bonus d'encaissement", value: bonus });
    if (actor.items.some((i) => i.type === "edge" && i.system?.swid === "iron-jaw")) {
      mods.push({ label: "Mâchoire de fer", value: 2 });
    }
    const noArmor = !actor.items.some((i) => i.type === "armor" && i.system?.equipStatus === 3);
    if (sysSetting("unarmoredHero") && isWildcard(actor) && noArmor) mods.push({ label: "Héros sans armure", value: 2 });
    return mods;
  };

  /** Encaisser : jet de Vigueur natif SWADE, puis dépense d'un Jeton (sauf encaissement gratuit). Renvoie le total, ou null si annulé. */
  const soakRoll = async (actor, { free = false } = {}) => {
    let r;
    try {
      r = await actor.rollAttribute("vigor", { flavour: `Encaisser (${nature})`, additionalMods: soakMods(actor) });
    } catch (err) {
      console.error("Gabarit | rollAttribute a échoué", err);
      ui.notifications.error("Gabarit : le jet de Vigueur a échoué (voir la console).");
      return null;
    }
    if (!r) return null;
    if (!free && !(await spendBenny(actor))) ui.notifications.warn("Gabarit : le Jeton n'a pas pu être déduit.");
    return r.total;
  };

  // ---------- boucle sur les jetons ----------
  const results = [];
  let stopped = false;

  for (const [i, token] of tokens.entries()) {
    try {
    const actor = token.actor;
    if (stopped) { results.push({ name: token.name, line: "non traité" }); continue; }
    if (actor.type === "vehicle") {
      results.push({ name: token.name, line: "véhicule ignoré (dégâts de véhicule à gérer à part)" });
      continue;
    }

    const roll = await new Roll(rollFormula).evaluate();
    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ token: token.document }),
      flavor: `Gabarit (${esc(nature)}) — ${esc(token.name)}`,
    });

    const toughness = Number(actor.system?.stats?.toughness?.value ?? 0);
    const armor = Number(actor.system?.stats?.toughness?.armor ?? 0);
    const wasShaken = isShaken(actor);
    let damage = roll.total;
    let pa = params.pa;
    const ability = ruleNoSecondWoundAbility([...actor.items]); // Robuste / Mort-vivant lu sur la fiche
    let noSecond = Boolean(ability);
    let soakedLine = "";
    let soakedTotal = 0;
    let freeSoakUsed = false;
    let line;
    // Résultat courant : règle de base, moins les Blessures déjà encaissées
    const compute = () => {
      const o = ruleDamage({ total: damage, toughness, armor, pa, shaken: wasShaken, noSecondShakenWound: noSecond });
      if (!soakedTotal) return o;
      const wounds = Math.max(0, o.wounds - soakedTotal);
      return { ...o, wounds, shaken: o.shaken && wounds > 0, clearShaken: wounds === 0 };
    };
    let out = compute();

    if (params.auto) {
      line = out.hit ? await applyOutcome(actor, out) : "Aucun effet";
      if (wasShaken && out.hit && out.raises === 0 && noSecond) line += ` (${ability ?? "capacité"} : pas de Blessure)`;
    } else {
      while (true) {
        const answer = await askToken({
          token, actor, out, damage, pa, formula: params.formula, soakedLine, noSecond, ability, freeSoakUsed,
          index: i + 1, count: tokens.length,
        });
        const choice = answer.choice;
        if (answer.damage !== damage || answer.pa !== pa || answer.noSecond !== noSecond) {
          damage = answer.damage;
          pa = answer.pa;
          noSecond = answer.noSecond;
          out = compute();
        }
        if (choice === "adjust") continue;
        if (choice === "apply") {
          line = out.hit || out.wounds ? await applyOutcome(actor, out) : "Aucun effet";
          if (wasShaken && out.hit && out.raises === 0 && noSecond) line += ` (${ability ?? "capacité"} : pas de Blessure)`;
          if (soakedTotal) line += ` (encaissé : ${soakedLine})`;
          break;
        }
        if (choice === "soak" || choice === "free") {
          const free = choice === "free";
          const total = await soakRoll(actor, { free });
          if (total === null) continue;
          if (free) freeSoakUsed = true;
          const s = ruleSoak(total, out.wounds);
          soakedTotal += s.removed;
          soakedLine = `Vigueur ${total}${free ? " (gratuit)" : ""} → ${plural(s.removed, "Blessure retirée", "Blessures retirées")}`;
          out = compute();
          continue;
        }
        if (choice === "skip") { line = "ignoré (rien appliqué)"; break; }
        stopped = true;
        line = "non traité";
        break;
      }
    }
    results.push({ name: token.name, total: damage, target: out.target, line, after: afterText(actor) });
    } catch (err) {
      console.error(`Gabarit | erreur sur ${token.name}`, err);
      results.push({ name: token.name, line: `erreur : ${err.message} (une partie a pu être appliquée, voir ci-dessous)`, error: true, after: token.actor ? afterText(token.actor) : "" });
    }
  }

  // ---------- compte rendu dans le chat ----------
  await postSummary({
    title: `Gabarit — ${nature}`,
    subtitle: `${params.formula}${params.pa ? `, PA ${params.pa}` : ""}`,
    cols: ["Dégâts", "Rés."],
    results,
  });
})();