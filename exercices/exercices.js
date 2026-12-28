/* Exercices de programmation de l'etabli : enonces, montages prets a l'emploi et verifications
 * automatiques du comportement du programme (broches, UART, boutons, afficheurs...).
 * Les donnees sont dans exercices.json ; l'etat de l'etabli vient de window.Etabli (index.html). */
(function () {
  "use strict";
  var E = window.Etabli;
  if (!E) return;
  var $ = function (id) { return document.getElementById(id); };
  var esc = E.esc;

  var DATA = null;            // contenu de exercices.json
  var cur = null;             // exercice en cours
  var st = null;              // etat des verifications de l'exercice en cours
  var shown = null;           // exercice affiche dans la fenetre (null = liste)
  var LS_CUR = "etabli-exo", LS_DONE = "etabli-exo-faits", LS_MIN = "etabli-exo-reduit";

  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var done = lsGet(LS_DONE, []);

  // Textes communs
  var ZONES = {
    Includes: ["Includes", "en haut du fichier, avec les #include"],
    PTD: ["PTD", "types (typedef), avant les variables"],
    PD: ["PD", "constantes (#define)"],
    PV: ["PV", "variables globales"],
    "0": ["0", "fonctions, juste avant main()"],
    "2": ["2", "dans main(), avant la boucle : exécuté une seule fois"],
    "3": ["3", "dans la boucle while (1) : répété sans fin"],
    "4": ["4", "après main() : fonctions de rappel"]
  };
  var MODE_CODE = { "in": 0, out: 1, af: 2, an: 3 };
  var MODE_NAME = ["une entrée", "une sortie", "un périphérique", "analogique"];
  var MODE_CUBE = { out: "GPIO_Output", "in": "GPIO_Input (ou GPIO_EXTI)", an: "ADC1_IN…", af: "la fonction du périphérique (I2C, SPI…)" };
  var COLOR_LABEL = { rouge: "rouge", vert: "vert", jaune: "orange", bleu: "bleu", magenta: "magenta", cyan: "cyan", blanc: "blanc", "éteinte": "éteint" };
  var TERM_LABEL = { "1": "patte 1", "2": "patte 2", A: "+", K: "−", P: "+", N: "−", COM: "commun" };

  function stars(n) { return "●●●".slice(0, n) + "<span style='opacity:.3'>" + "●●●".slice(n) + "</span>"; }
  function codeHtml(lines) {
    return esc(lines.join("\n")).replace(/\/\*[\s\S]*?\*\//g, function (m) { return "<span class='cm'>" + m + "</span>"; });
  }
  function codeBlocks(parts) {
    return parts.map(function (p) {
      var z = ZONES[p.zone] || [p.zone, ""];
      return "<div class='codeblock'><div class='code-head'><span>main.c · <b>/* USER CODE BEGIN " + esc(z[0]) + " */</b> — " + esc(z[1]) +
        "</span><button class='btn small' type='button' data-copy>Copier</button></div><pre><code>" + codeHtml(p.code) + "</code></pre></div>";
    }).join("");
  }
  function inline(s) {
    // dans les textes de exercices.json, `...` marque du code
    return esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  }
  function headerName(pinRef) {
    var cfg = E.config(), p = pinRef.split(".");
    return cfg && cfg.headers && cfg.headers[p[0]] ? cfg.headers[p[0]][Number(p[1]) - 1] : pinRef;
  }

  // Reglages CubeMX
  function cubeSteps(cube) {
    var out = [], outs = [], labels = [];
    (cube.gpio || []).forEach(function (g) {
      if (g.label) labels.push(g);
      if (g.mode === "out") outs.push(g.pin);
      else if (g.mode === "in")
        out.push("Clique sur <b>" + g.pin + "</b> → <code>GPIO_Input</code>. Puis <i>System Core → GPIO</i>, ligne " + g.pin +
          " : <i>GPIO Pull-up/Pull-down</i> = <code>Pull-up</code>.");
      else {
        var n = Number(g.pin.slice(2)), line = n <= 4 ? "EXTI line" + n + " interrupt" : n <= 9 ? "EXTI line[9:5] interrupts" : "EXTI line[15:10] interrupts";
        out.push("Clique sur <b>" + g.pin + "</b> → <code>GPIO_EXTI" + n + "</code>. Puis <i>System Core → GPIO</i>, ligne " + g.pin +
          " : <i>GPIO mode</i> = <code>External Interrupt Mode with Falling edge trigger detection</code> et <i>GPIO Pull-up/Pull-down</i> = <code>Pull-up</code>.");
        out.push("<b>Étape facile à oublier :</b> active l'interruption dans le NVIC. <i>System Core → NVIC</i> (ou <i>System Core → GPIO</i>, onglet <i>NVIC</i>) : coche <code>" +
          line + "</code>. Sans ça, CubeMX ne génère pas <code>" + (n <= 4 ? "EXTI" + n : n <= 9 ? "EXTI9_5" : "EXTI15_10") +
          "_IRQHandler</code> dans <code>stm32f4xx_it.c</code> et ta fonction n'est jamais appelée.");
      }
    });
    if (outs.length) out.unshift("Clique sur <b>" + outs.join(", ") + "</b> → <code>GPIO_Output</code>" + (outs.length > 1 ? " (une broche après l'autre)" : "") + ".");
    if (cube.adc) {
      out.push("Clique sur <b>" + cube.adc.pin + "</b> → <code>ADC1_IN" + cube.adc.channel + "</code> (ou <i>Analog → ADC1</i> : coche IN" + cube.adc.channel +
        "). Garde les réglages par défaut : 12 bits, une seule conversion, déclenchement logiciel.");
      out.push("<b>Une seule entrée cochée :</b> dans <i>Analog → ADC1</i>, seul <code>IN" + cube.adc.channel + "</code> doit être coché. Si une autre entrée l'est encore " +
        "(d'un exercice précédent), décoche-la et remets sa broche en <code>Reset_State</code>. Avec plusieurs entrées cochées, CubeMX ne règle que la première " +
        "dans <code>MX_ADC1_Init</code> (<code>sConfig.Channel</code>), et <code>hadc1</code> mesure la mauvaise broche.");
    }
    if (cube.spi1)
      out.push("SPI1 est déjà actif sur PA5 (SCK) et PA7 (MOSI) dans un projet créé depuis la carte (il sert à l'accéléromètre). Sinon : <i>Connectivity → SPI1</i> → Mode <code>Full-Duplex Master</code>, <i>Data Size</i> 8 bits.");
    if (cube.i2c1)
      out.push("I2C1 est déjà actif sur PB6 (SCL) et PB9 (SDA) dans un projet créé depuis la carte (il sert à la puce audio). Sinon : <i>Connectivity → I2C1</i> → <code>I2C</code>, avec SCL sur PB6 et SDA sur PB9.");
    if (cube.uart || cube.uartIrq)
      out.push("USART2 doit être actif : <i>Connectivity → USART2</i> → Mode <code>Asynchronous</code> (PA2 / PA3, 115200 bauds).");
    if (cube.uartIrq)
      out.push("<b>Étape facile à oublier :</b> dans <i>Connectivity → USART2</i>, onglet <i>NVIC Settings</i>, coche <code>USART2 global interrupt</code>. Sans ça, la réception en interruption ne prévient jamais ton programme.");
    if (cube.tim) {
      var t = cube.tim;
      out.push("Vérifie l'horloge du timer : onglet <i>Clock Configuration</i>, case <i>APB1 Timer clocks</i> = <b>" + t.clockMHz + " MHz</b> (APB1 à 4 MHz, et les timers reçoivent le double).");
      out.push("<i>Timers → TIM" + t.n + "</i> : <i>Clock Source</i> = <code>Internal Clock</code>.");
      out.push("Onglet <i>Parameter Settings</i> : <i>Prescaler</i> = <code>" + t.psc + "</code>, <i>Counter Mode</i> = <code>Up</code>, <i>Counter Period</i> = <code>" + t.arr +
        "</code>. Durée = (" + t.psc + " + 1) × (" + t.arr + " + 1) / " + t.clockMHz + " MHz = <b>" + Math.round((t.psc + 1) * (t.arr + 1) / (t.clockMHz * 1000)) + " ms</b>.");
      out.push("<b>Étape facile à oublier :</b> onglet <i>NVIC Settings</i> de TIM" + t.n + " : coche <code>TIM" + t.n + " global interrupt</code>.");
    }
    if (labels.length)
      out.push("Facultatif : clic droit sur une broche → <i>Enter User Label</i> (par exemple <code>" + esc(labels[0].label) + "</code>). CubeMX crée alors <code>" +
        esc(labels[0].label) + "_Pin</code> et <code>" + esc(labels[0].label) + "_GPIO_Port</code>, utilisables à la place de <code>GPIO_PIN_…</code> et <code>GPIO…</code>.");
    if (!out.length) return "";
    out.push("Enregistre le .ioc (<kbd>Ctrl</kbd>+<kbd>S</kbd>) et accepte de générer le code.");
    return "<ol>" + out.map(function (s) { return "<li>" + s + "</li>"; }).join("") + "</ol>";
  }

  function uartHtml(u) {
    return "<section class='exo-sec'><h3>Ce qui doit s'afficher dans la console UART</h3>" +
      "<div class='codeblock'><div class='code-head'><span>Console UART — exemple de ce que tu dois obtenir</span></div><pre class='console-ex'>" +
      esc(u.exemple.join("\n")) + "</pre></div><ul>" + u.regles.map(function (r) { return "<li>" + inline(r) + "</li>"; }).join("") + "</ul></section>";
  }

  function montageHtml(exo) {
    var m = exo.montage;
    if (!m.components.length)
      return "<p>Seulement la carte : les LED LD4 (verte, PD12), LD3 (orange, PD13), LD5 (rouge, PD14), LD6 (bleue, PD15) et le bouton bleu B1 (PA0).</p>";
    return "<ul>" + m.components.map(function (c) {
      var legs = m.wires.filter(function (w) { return w.from.split(".")[0] === c.id; }).map(function (w) {
        var t = w.from.split(".")[1];
        return (TERM_LABEL[t] || t) + " → " + headerName(w.to);
      });
      return "<li><b>" + esc(c.label || c.id) + "</b> : " + esc(legs.join(", ")) + "</li>";
    }).join("") + "</ul><p class='hint'>Tout est câblé pour toi par « Commencer ». Les curseurs et boutons des composants servent à tester ton programme.</p>";
  }

  // Fenetre : liste et enonces
  var modal = document.createElement("div");
  modal.className = "exo-modal";
  modal.hidden = true;
  modal.innerHTML = "<div class='exo-dialog' role='dialog' aria-modal='true' aria-labelledby='exo-title'>" +
    "<header class='exo-head'><button class='btn ghost small' id='exo-back' type='button'>← Tous les exercices</button>" +
    "<h2 id='exo-title'>Exercices</h2><span class='spacer'></span><button class='btn ghost' id='exo-close' type='button' aria-label='Fermer'>✕</button></header>" +
    "<div class='exo-body' id='exo-body'></div><footer class='exo-foot' id='exo-foot'></footer></div>";
  document.body.appendChild(modal);

  function openModal(exo) {
    if (!DATA) { E.toast("Les exercices ne sont pas chargés (exercices/exercices.json).", true); return; }
    shown = exo || null;
    modal.hidden = false;
    if (exo) renderDetail(exo); else renderList();
    $("exo-body").scrollTop = 0;
  }
  function closeModal() { modal.hidden = true; }

  function renderList() {
    $("exo-back").hidden = true;
    $("exo-title").textContent = "Exercices de programmation";
    var html = "<details class='exo-intro'" + (done.length ? "" : " open") + "><summary>Avant de commencer : comment ça marche</summary>" +
      "<p>Les exercices se font dans un projet STM32CubeIDE créé depuis la carte STM32F407G-DISC1. " +
      "Ils portent sur le code : le montage est câblé pour toi, et l'établi vérifie tout seul ce que fait ton programme.</p><ol>" +
      "<li>Choisis un exercice et clique sur <b>Commencer</b> : l'établi reçoit le montage (<kbd>Ctrl</kbd>+<kbd>Z</kbd> pour retrouver le tien).</li>" +
      "<li>Si l'énoncé demande des réglages CubeMX, ouvre le fichier <code>.ioc</code> du projet, fais-les, puis génère le code.</li>" +
      "<li>Écris ton code dans <code>Core/Src/main.c</code>, <b>uniquement entre</b> <code>/* USER CODE BEGIN … */</code> et <code>/* USER CODE END … */</code> : le reste est effacé à chaque génération.</li>" +
      "<li>Compile (🔨). La première fois, choisis le <code>.elf</code> du projet dans le menu Programme ; ensuite, <b>⟳ Redémarrer</b> recharge la nouvelle version.</li>" +
      "<li>Le panneau de l'exercice, en haut à droite, coche les vérifications au fur et à mesure.</li></ol>" +
      "<p><b>Où écrire dans <code>main.c</code> ?</b> Chaque étape d'un exercice indique sa zone :</p><ul class='zones'>" +
      Object.keys(ZONES).map(function (k) { return "<li><code>USER CODE BEGIN " + esc(ZONES[k][0]) + "</code> : " + esc(ZONES[k][1]) + "</li>"; }).join("") +
      "</ul><p class='hint'>Pour la zone 3, tu peux aussi écrire juste après <code>while (1) {</code>, dans la zone <code>WHILE</code> : c'est la même boucle.</p>" +
      "<p class='hint'>Avant d'écrire le code d'un nouvel exercice, retire celui du précédent (dans la boucle notamment).</p></details>";
    DATA.parties.forEach(function (p) {
      var list = DATA.exercices.filter(function (x) { return x.partie === p.id; });
      html += "<section class='exo-part'><h3>" + esc(p.titre) + "</h3><div class='exo-grid'>" + list.map(function (x) {
        var ok = done.indexOf(x.id) >= 0;
        return "<button type='button' class='exo-card" + (ok ? " done" : "") + (cur && cur.id === x.id ? " current" : "") + "' data-exo='" + x.id + "'>" +
          "<span class='num'>" + (ok ? "✓" : x.num) + "</span><span class='t'>" + esc(x.titre) + " <span class='exo-lvl'>" + stars(x.niveau) + "</span></span>" +
          "<span class='n'>" + esc(x.notions.slice(0, 3).join(" · ")) + "</span></button>";
      }).join("") + "</div></section>";
    });
    $("exo-body").innerHTML = html;
    $("exo-foot").innerHTML = "<span class='hint' style='margin:0;flex:1'>" + done.length + " / " + DATA.exercices.length + " exercices réussis</span>" +
      (cur ? "<button class='btn' type='button' data-act='hud'>Revenir à l'exercice " + cur.num + "</button>" : "") +
      "<button class='btn' type='button' data-act='close'>Fermer</button>";
  }

  function renderDetail(exo) {
    $("exo-back").hidden = false;
    $("exo-title").textContent = "Exercice " + exo.num + " · " + exo.titre;
    var cube = cubeSteps(exo.cubemx || {});
    var html = "<div class='row' style='flex-wrap:wrap;gap:6px 10px'><span class='exo-lvl'>" + stars(exo.niveau) + "</span><div class='chips'>" +
      exo.notions.map(function (n) { return "<span class='chip'>" + esc(n) + "</span>"; }).join("") + "</div></div>" +
      "<div class='status info' style='margin-top:10px'><b>Objectif.</b> " + inline(exo.objectif) + "</div>" +
      (exo.arduino ? "<p class='hint' style='margin-top:-4px'>Sur Arduino, l'équivalent serait : <code>" + esc(exo.arduino) + "</code></p>" : "") +
      (exo.uart ? uartHtml(exo.uart) : "") +
      "<section class='exo-sec'><h3>Le montage</h3>" + montageHtml(exo) + "</section>" +
      "<section class='exo-sec'><h3>Bon à savoir</h3><ul>" + exo.explications.map(function (s) { return "<li>" + inline(s) + "</li>"; }).join("") + "</ul></section>" +
      "<section class='exo-sec'><h3>Dans CubeMX</h3>" + (cube || "<p>Rien à changer : PD12 à PD15 (les LED de la carte) sont déjà des sorties dans un projet créé depuis la carte.</p>") + "</section>" +
      "<section class='exo-sec'><h3>Les fonctions à utiliser</h3><dl class='fn-list'>" + exo.fonctions.map(function (f) {
        return "<dt><code>" + esc(f.sig) + "</code></dt><dd>" + inline(f.role) + "</dd>";
      }).join("") + "</dl></section>" +
      "<section class='exo-sec'><h3>À coder, étape par étape</h3>" + exo.etapes.map(function (s) {
        var z = ZONES[s.zone] || [s.zone, ""];
        return "<div class='step-zone'><div class='zone-head'>main.c, entre <code>/* USER CODE BEGIN " + esc(z[0]) + " */</code> et <code>END " + esc(z[0]) +
          "</code> — " + esc(z[1]) + "</div><ol>" + s.items.map(function (it) { return "<li>" + inline(it) + "</li>"; }).join("") + "</ol></div>";
      }).join("") + "</section>";
    if (exo.squelette)
      html += "<section class='exo-sec'><h3>Point de départ</h3>" + codeBlocks(exo.squelette) + "</section>";
    html += "<section class='exo-sec'><h3>Indices</h3>" + exo.indices.map(function (s, i) {
      return "<details class='reveal'><summary>Indice " + (i + 1) + "</summary>" + inline(s) + "</details>";
    }).join("") +
      "<details class='reveal solution'><summary>Voir la solution (essaie d'abord !)</summary>" + codeBlocks(exo.solution) + "</details></section>" +
      "<section class='exo-sec'><h3>Ce qui est vérifié automatiquement</h3><ul>" + checksOf(exo).map(function (c) { return "<li>" + esc(c.label) + "</li>"; }).join("") + "</ul></section>" +
      "<section class='exo-sec'><h3>Pour aller plus loin</h3><ul>" + exo.plusLoin.map(function (s) { return "<li>" + inline(s) + "</li>"; }).join("") + "</ul></section>";
    $("exo-body").innerHTML = html;
    var next = nextOf(exo), isCur = cur && cur.id === exo.id;
    $("exo-foot").innerHTML = (next ? "<button class='btn ghost' type='button' data-act='next' style='margin-right:auto'>Exercice " + next.num + " →</button>" : "") +
      (isCur ? "<button class='btn' type='button' data-act='hud'>Revenir à l'établi</button>" : "") +
      "<button class='btn primary' type='button' data-act='start'>" + (isCur ? "Recommencer : recâbler l'établi" : "Commencer : préparer l'établi") + "</button>";
  }

  function nextOf(exo) {
    var i = DATA.exercices.indexOf(exo);
    return i >= 0 && i + 1 < DATA.exercices.length ? DATA.exercices[i + 1] : null;
  }

  modal.addEventListener("click", function (e) {
    if (e.target === modal) { closeModal(); return; }
    var card = e.target.closest("[data-exo]");
    if (card) { openModal(byId(card.dataset.exo)); return; }
    var copy = e.target.closest("[data-copy]");
    if (copy) { copyCode(copy); return; }
    var act = e.target.closest("[data-act]");
    if (!act) return;
    var a = act.dataset.act;
    if (a === "close") closeModal();
    else if (a === "hud") closeModal();
    else if (a === "next") openModal(nextOf(shown));
    else if (a === "start") { startExercise(shown); closeModal(); }
  });
  $("exo-back").addEventListener("click", function () { openModal(null); });
  $("exo-close").addEventListener("click", closeModal);
  // fenetre ouverte : les raccourcis de l'etabli (Suppr, Ctrl+Z...) ne doivent pas agir derriere
  document.addEventListener("keydown", function (e) {
    if (modal.hidden) return;
    e.stopPropagation();
    if (e.key === "Escape") closeModal();
  }, true);

  function copyCode(btn) {
    var text = btn.closest(".codeblock").querySelector("pre").textContent;
    function ok() { btn.textContent = "Copié ✓"; setTimeout(function () { btn.textContent = "Copier"; }, 1500); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, function () { E.toast("Copie impossible : sélectionne le code à la main.", true); });
    else E.toast("Copie impossible : sélectionne le code à la main.", true);
  }

  function byId(id) { return DATA && DATA.exercices.filter(function (x) { return x.id === id; })[0]; }

  // Demarrer un exercice
  function startExercise(exo) {
    var cfg = E.config();
    if (!cfg) { E.toast("Renode n'est pas connecté.", true); return; }
    var data = { elf: cfg.elf, sysclkHz: cfg.sysclkHz, components: exo.montage.components, wires: exo.montage.wires };
    if (!E.send("IMPORT|exercice-" + exo.num + "|" + JSON.stringify(data))) return;
    setCurrent(exo);
    E.toast("Établi prêt pour l'exercice " + exo.num + ". Ctrl+Z rend ton montage précédent.");
  }
  function setCurrent(exo) {
    cur = exo;
    lsSet(LS_CUR, exo ? exo.id : null);
    resetChecks();
    document.body.classList.toggle("exo-on", !!exo);
    renderHud(true);
  }
  function resetChecks() { st = cur ? { start: Date.now(), run: E.runStart(), passed: {}, data: {}, won: false, vals: {} } : null; }

  // Verifications
  function checksOf(exo) {
    var list = [{ t: "prog", label: "Ton programme tourne" }];
    if (exo.montage.components.length) list.push({ t: "montage", label: "Le montage de l'exercice est en place" });
    return list.concat(exo.checks);
  }
  var LIVE = { prog: 1, montage: 1, mode: 1, exti: 1, irq: 1 };
  var NAMED_COLORS = [["noir", [0, 0, 0]], ["blanc", [255, 255, 255]], ["rouge", [255, 0, 0]], ["vert", [0, 255, 0]], ["bleu", [0, 0, 255]],
    ["jaune", [255, 255, 0]], ["cyan", [0, 255, 255]], ["magenta", [255, 0, 255]], ["gris", [128, 128, 128]]];
  function colorDist(a, b) { return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])); }
  function colorName(rgb) {
    var best = NAMED_COLORS[0];
    NAMED_COLORS.forEach(function (c) { if (colorDist(c[1], rgb) < colorDist(best[1], rgb)) best = c; });
    return best[0] + " (" + rgb.join(", ") + ")";
  }
  function sentChar(u, ch) { return u.s.replace(/[\r\n]/g, "") === ch; }
  function streakDet(res, n, lastDet) {
    var streak = 0;
    for (var i = res.length - 1; i >= 0 && res[i]; i--) streak++;
    return { ok: false, warn: res.length > 0 && !res[res.length - 1], det: (res.length && !res[res.length - 1] ? lastDet + " " : "") + "Réussis de suite : " + streak + " / " + n + "." };
  }

  function now() { return Date.now(); }
  function level(name) { var p = E.pin(name); return p ? p.level : null; }
  function levelAt(name, t) {
    var h = E.pinHist[name];
    if (!h || !h.length || h[0].t > t) return null;
    for (var i = h.length - 1; i >= 0; i--) if (h[i].t <= t) return h[i].v;
    return null;
  }
  function edgesSince(name, t0) { return (E.pinHist[name] || []).filter(function (e) { return !e.first && e.t >= t0; }); }
  function presses(btn, t0) {
    var out = [], log = E.btnLog;
    for (var i = 0; i < log.length; i++) {
      if (log[i].id !== btn || !log[i].pressed || log[i].t < t0) continue;
      var rel = null, nxt = null;
      for (var j = i + 1; j < log.length; j++) {
        if (log[j].id !== btn) continue;
        if (!log[j].pressed && !rel) rel = log[j];
        if (log[j].pressed) { nxt = log[j]; break; }
      }
      out.push({ t: log[i].t, rel: rel ? rel.t : null, next: nxt ? nxt.t : null });
    }
    return out;
  }
  // Retire les etats fugitifs (ecritures broche par broche) et fusionne les doublons.
  function stable(hist, minMs, key) {
    var out = [];
    for (var i = 0; i < hist.length; i++) {
      var end = i + 1 < hist.length ? hist[i + 1].t : now();
      if (end - hist[i].t < minMs && i + 1 < hist.length) continue;
      if (out.length && out[out.length - 1].v === hist[i][key]) continue;
      out.push({ t: hist[i].t, v: hist[i][key] });
    }
    for (var k = 0; k < out.length; k++) out[k].dur = (k + 1 < out.length ? out[k + 1].t : now()) - out[k].t;
    return out;
  }
  // Valeur du composant (curseur) suivie dans le temps, pour comparer avec ce qu'affiche le programme.
  var VALUE_FIELD = { pot: "percent", tmp36: "temperature", ldr: "lux", bme280: "temperature" };
  function trackValue(compId, field) {
    var key = compId + "|" + field, c = E.comp(compId), h = st.vals[key] = st.vals[key] || [];
    if (!c || typeof c[field] !== "number") return h;
    if (!h.length || h[h.length - 1].v !== c[field]) h.push({ t: now(), v: c[field] });
    return h;
  }
  function valuesBetween(h, t0, t1) {
    var out = [];
    for (var i = 0; i < h.length; i++) {
      var end = i + 1 < h.length ? h[i + 1].t : Infinity;
      if (h[i].t <= t1 && end >= t0) out.push(h[i].v);
    }
    return out;
  }
  function expected(type, expect, v) {
    if (expect !== "raw") return v;
    var volts = type === "pot" ? v * 3.3 / 100 : type === "ldr" ? v / 1000 * 3.3 : 0.5 + v / 100;
    return Math.max(0, Math.min(4095, volts * 4095 / 3.3));
  }
  function uartLinesSince(t0) { return E.uartHist.filter(function (l) { return l.t >= t0 && l.s.trim() !== ""; }); }
  function formatDet(line, format) {
    var s = line.length > 40 ? line.slice(0, 40) + "…" : line;
    return "Reçu : « " + s + " ». Attendu, par exemple : « " + format + " » (espaces compris).";
  }
  function fmt(n) { return Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1); }

  var CHECKS = {
    prog: function () {
      var cfg = E.config(), elf = cfg && cfg.elf || "";
      if (!cfg) return { ok: false, det: "Renode n'est pas connecté." };
      if (!elf) return { ok: false, det: "Aucun programme : choisis ton .elf dans le menu Programme." };
      if (/\/demo\/demo\.elf$/i.test(elf)) return { ok: false, det: "C'est la démo qui est chargée : choisis ton programme dans le menu Programme." };
      if (E.status() === "en pause") return { ok: false, det: "La simulation est en pause." };
      if (E.status() !== "en marche") return { ok: false, det: "La simulation démarre…" };
      return { ok: true, det: elf.split("/").pop() };
    },
    montage: function () {
      var cfg = E.config();
      if (!cfg) return { ok: false };
      var missing = cur.montage.wires.filter(function (w) {
        return !cfg.wires.some(function (x) { return x.from === w.from && x.to === w.to; });
      });
      return missing.length ? { ok: false, det: missing.length + " fil(s) manquant(s) : clique sur « Énoncé » puis « Recommencer »." } : { ok: true };
    },
    mode: function (c) {
      var bad = c.pins.filter(function (p) { var s = E.pin(p); return !s || s.mode !== MODE_CODE[c.mode]; });
      if (!bad.length) return { ok: true };
      var s = E.pin(bad[0]);
      return { ok: false, det: bad.join(", ") + (s ? " est " + MODE_NAME[s.mode] : " n'est pas configurée") + ". Dans CubeMX : " + MODE_CUBE[c.mode] + ", génère le code et recompile." };
    },
    // Interruption externe : ligne EXTI demasquee, bon front, et interruption activee dans le NVIC.
    exti: function (c) {
      var q = E.irq(), n = c.line, bit = 1 << n, irq = n <= 4 ? 6 + n : n <= 9 ? 23 : 40;
      var name = n <= 4 ? "EXTI line" + n + " interrupt" : n <= 9 ? "EXTI line[9:5] interrupts" : "EXTI line[15:10] interrupts";
      if (q.imr === undefined) return { ok: false, det: "Ferme et relance Renode : cette vérification demande la dernière version du plugin." };
      if (!(q.imr & bit)) return { ok: false, det: "La ligne EXTI" + n + " n'est pas active : dans CubeMX, " + c.pin + " doit être en GPIO_EXTI" + n + " (pas GPIO_Input)." };
      if (!((c.edge === "rising" ? q.rtsr : q.ftsr) & bit))
        return { ok: false, det: "Le front " + (c.edge === "rising" ? "montant" : "descendant") + " n'est pas choisi : System Core → GPIO → " + c.pin + " → GPIO mode." };
      if (!q.iser || !((q.iser[irq >> 5] >>> (irq & 31)) & 1))
        return { ok: false, det: "L'interruption n'est pas activée dans le NVIC : dans CubeMX, System Core → NVIC, coche « " + name + " », génère le code et recompile. Sans ça, ta fonction n'est jamais appelée." };
      return { ok: true };
    },
    // Une interruption de peripherique (timer, UART...) est-elle activee dans le NVIC ?
    irq: function (c) {
      var q = E.irq();
      if (!q.iser) return { ok: false, det: "Ferme et relance Renode : cette vérification demande la dernière version du plugin." };
      if ((q.iser[c.irq >> 5] >>> (c.irq & 31)) & 1) return { ok: true };
      return { ok: false, det: "Pas activée : dans CubeMX, " + c.where + ", coche « " + c.name + " », génère le code et recompile." };
    },
    // Un caractere envoye depuis la console inverse une broche.
    rxToggle: function (c) {
      var t = now(), res = [], det = "";
      E.uartInLog.forEach(function (u) {
        if (u.t < st.start || !sentChar(u, c.ch) || t < u.t + 500) return;
        var before = levelAt(c.pin, u.t - 10), after = levelAt(c.pin, u.t + 400);
        if (before === null || after === null) return;
        if (before === after) det = "Le dernier « " + c.ch + " » n'a pas changé " + c.pin + ".";
        res.push(before !== after);
      });
      if (!res.length) return { ok: false, det: "Tape « " + c.ch + " » dans la zone « Envoyer au programme » sous la console, puis Entrée." };
      var tail = res.slice(-c.n);
      if (tail.length === c.n && tail.every(Boolean)) return { ok: true };
      return streakDet(res, c.n, det);
    },
    // Un caractere envoye depuis la console recoit une reponse au bon format, qui decrit l'etat reel des broches.
    rxReply: function (c) {
      var t = now(), re = new RegExp(c.re), res = [], det = "";
      E.uartInLog.forEach(function (u) {
        if (u.t < st.start || !sentChar(u, c.ch) || t < u.t + 1000) return;
        var line = E.uartHist.filter(function (l) { return l.t > u.t && l.t <= u.t + 1000 && l.s.trim(); })[0];
        if (!line) { res.push(false); det = "Pas de réponse après le dernier « " + c.ch + " »."; return; }
        var m = re.exec(line.s);
        if (!m) { res.push(false); det = formatDet(line.s, c.format); return; }
        var real = c.pins.map(function (p) { return levelAt(p, line.t); });
        var ok = real.every(function (v, i) { return Number(m[i + 1]) === v; });
        if (!ok) det = "Réponse « " + line.s.trim() + " », mais en réalité " + c.pins.map(function (p, i) { return p + " = " + real[i]; }).join(", ") + ".";
        res.push(ok);
      });
      if (!res.length) return { ok: false, det: "Tape « " + c.ch + " » dans la zone « Envoyer au programme », puis Entrée." };
      var tail = res.slice(-c.n);
      if (tail.length === c.n && tail.every(Boolean)) return { ok: true };
      return streakDet(res, c.n, det);
    },
    // Couleurs de quelques points de l'ecran, telles qu'un vrai ecran les afficherait.
    screen: function (c) {
      if (!E.screenPixel(c.comp, 0, 0)) return { ok: false, det: "L'écran n'a encore rien affiché." };
      for (var i = 0; i < c.points.length; i++) {
        var p = c.points[i], px = E.screenPixel(c.comp, p.x, p.y);
        if (!px || colorDist(px, p.rgb) > c.tol)
          return { ok: false, warn: true, det: "Au point (" + p.x + ", " + p.y + "), " + p.what + " : l'écran montre " + (px ? colorName(px) : "rien") + "." };
      }
      return { ok: true };
    },
    // La position envoyee sur l'UART correspond a l'endroit touche.
    touchUart: function (c) {
      var re = new RegExp(c.re), t = now(), hits = [], det = "";
      var downs = E.touchLog.filter(function (e) { return e.id === c.comp && e.action === "down" && e.t >= st.start && t >= e.t + 300; });
      downs.forEach(function (d) {
        var seen = null;
        var ok = E.uartHist.some(function (l) {
          if (l.t < d.t || l.t > d.t + 1500) return false;
          var m = re.exec(l.s);
          if (!m) return false;
          seen = [Number(m[1]), Number(m[2])];
          return Math.abs(seen[0] - d.x) <= c.tol && Math.abs(seen[1] - d.y) <= c.tol;
        });
        if (ok) { if (!hits.some(function (h) { return Math.abs(h.x - d.x) + Math.abs(h.y - d.y) < 20; })) hits.push(d); }
        else det = seen ? "Doigt en (" + d.x + ", " + d.y + "), position envoyée (" + seen[0] + ", " + seen[1] + ")." +
            // 4 octets lus d'un coup : le modele Renode renvoie 4 fois XH (0x80), d'ou (128, 128)
            (seen[0] === 128 && seen[1] === 128 ? " Tu lis sans doute les 4 octets d'un coup : lis chaque registre séparément." : "") :
          "Aucune ligne « Touch … » après l'appui en (" + d.x + ", " + d.y + ").";
      });
      if (hits.length >= c.n) return { ok: true };
      return { ok: false, warn: !!det, det: (det ? det + " " : downs.length ? "Touche un autre endroit, à plus de 20 pixels. " : "Clique sur l'écran tactile pour le toucher. ") +
        "(" + hits.length + " / " + c.n + ")" };
    },
    // Un point blanc apparait a l'endroit touche.
    touchDraw: function (c) {
      var t = now(), hits = [], det = "";
      E.touchLog.forEach(function (d) {
        if (d.id !== c.comp || d.action !== "down" || d.t < st.start || t < d.t + 800) return;
        var px = E.screenPixel(c.comp, d.x, d.y);
        if (px && Math.min(px[0], px[1], px[2]) > 190) { if (!hits.some(function (h) { return Math.abs(h.x - d.x) + Math.abs(h.y - d.y) < 20; })) hits.push(d); }
        else det = "Au point touché (" + d.x + ", " + d.y + "), l'écran montre " + (px ? colorName(px) : "rien") + " au lieu de blanc.";
      });
      if (hits.length >= c.n) return { ok: true };
      return { ok: false, warn: !!det, det: (det ? det + " " : "Clique sur l'écran tactile à 2 endroits. ") + "(" + hits.length + " / " + c.n + ")" };
    },
    steady: function (c) {
      var t = now(), worst = Infinity;
      for (var i = 0; i < c.pins.length; i++) {
        var p = c.pins[i], h = E.pinHist[p], lv = level(p);
        if (lv !== c.level) return { ok: false, det: p + " est à " + lv + " (attendu : " + c.level + ")." };
        var since = Math.max(h ? h[h.length - 1].t : t, st.start);
        worst = Math.min(worst, t - since);
      }
      return worst >= c.ms ? { ok: true } : { ok: false, det: "Encore un instant…" };
    },
    blink: function (c) {
      var e = edgesSince(c.pin, st.start);
      if (e.length < 2) return { ok: false, det: e.length ? "Un seul changement vu pour l'instant." : c.pin + " ne change pas." };
      var last = e.slice(-c.edges), gaps = [];
      for (var i = 1; i < last.length; i++) gaps.push(last[i].t - last[i - 1].t);
      var sorted = gaps.slice().sort(function (a, b) { return a - b; }), med = sorted[Math.floor(sorted.length / 2)];
      var inRange = gaps.every(function (g) { return g >= c.half[0] && g <= c.half[1]; });
      if (last.length >= c.edges && inRange) return { ok: true };
      return { ok: false, det: "Changement d'état toutes les ~" + Math.round(med) + " ms (attendu : " + c.half[0] + " à " + c.half[1] + " ms)." };
    },
    seq: function (c) {
      var ev = [];
      c.pins.forEach(function (p, k) { edgesSince(p, st.start).forEach(function (e) { if (e.v === 1) ev.push({ t: e.t, k: k }); }); });
      ev.sort(function (a, b) { return a.t - b.t; });
      var run = 0, best = 0;
      for (var i = 0; i < ev.length; i++) {
        run = i > 0 && ev[i].k === (ev[i - 1].k + 1) % c.pins.length ? run + 1 : 1;
        best = Math.max(best, run);
      }
      return best >= c.steps ? { ok: true } : { ok: false, det: ev.length ? best + " / " + c.steps + " allumages dans l'ordre." : "Aucune de ces LED ne s'allume." };
    },
    exclusive: function (c) {
      var ev = [], lv = {}, t = now(), lastBad = st.start, bad = false, rises = 0;
      c.pins.forEach(function (p) { lv[p] = levelAt(p, st.start) || 0; edgesSince(p, st.start).forEach(function (e) { ev.push({ t: e.t, p: p, v: e.v }); }); });
      ev.sort(function (a, b) { return a.t - b.t; });
      function count() { return c.pins.filter(function (p) { return lv[p] === 1; }).length; }
      bad = count() > 1;
      for (var i = 0; i < ev.length;) {          // un releve des broches = un seul instant
        var tt = ev[i].t;
        if (bad) lastBad = tt;
        while (i < ev.length && ev[i].t === tt) { lv[ev[i].p] = ev[i].v; i++; }
        bad = count() > 1;
        if (bad) lastBad = tt;
      }
      if (bad) lastBad = t;
      ev.forEach(function (e) { if (e.v === 1 && e.t > lastBad) rises++; });
      if (t - lastBad >= c.ms && rises >= 4) return { ok: true };
      return { ok: false, det: lastBad > st.start ? "Plusieurs LED allumées en même temps il y a " + Math.round((t - lastBad) / 1000) + " s." : "Observation en cours…" };
    },
    follow: function (c) {
      var d = st.data[c._i] = st.data[c._i] || { on: false, off: false, bad: "" }, log = E.btnLog, t = now(), last = null;
      for (var i = log.length - 1; i >= 0; i--) if (log[i].id === c.btn) { last = log[i]; break; }
      var lv = level(c.pin);
      if (last && last.t >= st.start && t - last.t >= 300) {
        if (last.pressed) { if (lv === 1) d.on = true; else d.bad = "Bouton enfoncé, mais " + c.pin + " est à 0."; }
        else { if (lv === 0) d.off = true; else d.bad = "Bouton relâché, mais " + c.pin + " est toujours à 1."; }
      }
      if (d.on && d.off) return { ok: true };
      return { ok: false, warn: !!d.bad, det: d.bad || (d.on ? "Relâche le bouton : la LED doit s'éteindre." : "Maintiens le bouton enfoncé (clic long) : la LED doit s'allumer.") };
    },
    toggle: function (c) {
      var t = now(), res = [], det = "";
      presses(c.btn, st.start).forEach(function (p) {
        if (p.rel === null) return;
        var check = p.t + c.within, afterRel = p.next !== null ? Math.min(p.rel + c.within, p.next - 10) : p.rel + c.within;
        if (t < Math.max(check, afterRel) + 80) return;
        var before = levelAt(c.pin, p.t - 10), after = levelAt(c.pin, check), rel = levelAt(c.pin, afterRel), late = levelAt(c.pin, p.t + 1500);
        if (before === null || after === null) return;
        var ok = before !== after && rel === after;
        if (!ok) det = before === after ? (late !== null && late !== before && (p.next === null || p.next > p.t + 1500) ? "Réaction trop lente (plus de " + c.within + " ms)." : "Le dernier appui n'a pas changé " + c.pin + ".")
          : "La LED a aussi changé au relâchement.";
        res.push(ok);
      });
      var tail = res.slice(-c.n);
      if (tail.length === c.n && tail.every(Boolean)) return { ok: true };
      var streak = 0;
      for (var i = res.length - 1; i >= 0 && res[i]; i--) streak++;
      return { ok: false, warn: res.length > 0 && !res[res.length - 1], det: (res.length && !res[res.length - 1] ? det + " " : "") + "Réussis de suite : " + streak + " / " + c.n + "." };
    },
    // Les 3 dernieres lignes (non vides) recues doivent suivre le format attendu.
    uart: function (c) {
      var re = new RegExp(c.re, c.flags || ""), lines = uartLinesSince(st.start), tail = lines.slice(-3);
      if (!lines.length) return { ok: false, det: "Rien reçu sur l'UART depuis le début de l'exercice." };
      var bad = tail.filter(function (l) { return !re.test(l.s); });
      if (!bad.length) return { ok: true };
      return { ok: false, warn: true, det: formatDet(bad[bad.length - 1].s, c.format) };
    },
    pressCount: function (c) {
      var re = new RegExp(c.re), t = now(), rs = E.runStart(), vals = [], res = [], det = "", lastSkipped = false;
      E.uartHist.forEach(function (l) { var m = re.exec(l.s); if (m && l.t >= rs) vals.push({ t: l.t, v: Number(m[1]) }); });
      function lastBefore(t1, t0) { var v = null; vals.forEach(function (x) { if (x.t < t1 && (t0 === undefined || x.t >= t0)) v = x.v; }); return v; }
      presses(c.btn, Math.max(st.start, rs)).forEach(function (p) {
        var end = p.next !== null ? p.next : (p.rel !== null && t - p.rel > 900 ? t : null);
        if (end === null) return;
        lastSkipped = !!(c.brief && p.rel !== null && p.rel - p.t > 300);   // appui long : pas compte ici
        if (lastSkipped) return;
        var before = lastBefore(p.t), after = lastBefore(end, p.t);
        var count = vals.filter(function (x) { return x.t >= p.t && x.t < end; }).length;
        if (before === null) before = 0;
        if (after === null) { res.push({ ok: false, long: false }); det = "Aucune ligne reçue après le dernier appui."; return; }
        var ok = after === before + 1;
        if (!ok) det = "Dernier appui : " + before + " → " + after + " (attendu " + (before + 1) + ").";
        if (ok && c.once && count > 1) {
          ok = false;
          det = count + " lignes reçues pour un seul appui : envoie la ligne seulement au début de l'appui, dans le if du front.";
        }
        res.push({ ok: ok, long: p.rel - p.t >= 600 });
      });
      var tail = res.slice(-c.n), hasLong = !c.long || tail.some(function (r) { return r.long; });
      if (tail.length === c.n && tail.every(function (r) { return r.ok; }) && hasLong) return { ok: true };
      var streak = 0;
      for (var i = res.length - 1; i >= 0 && res[i].ok; i--) streak++;
      var needLong = streak >= c.n && !hasLong;
      return { ok: false, warn: res.length > 0 && !res[res.length - 1].ok,
        det: (lastSkipped ? "Fais des appuis brefs (un simple clic). " : "") + (res.length && !res[res.length - 1].ok ? det + " " : "") +
          (needLong ? "Fais aussi un appui long (plus d'une demi-seconde)." : "Réussis de suite : " + streak + " / " + c.n + ".") };
    },
    uartVal: function (c) {
      var re = new RegExp(c.re), comp = E.comp(c.comp);
      if (!comp) return { ok: false, det: "Composant absent : recommence l'exercice." };
      var field = c.expect === "raw" ? VALUE_FIELD[comp.type] : c.expect, h = trackValue(c.comp, field);
      var d = st.data[c._i] = st.data[c._i] || { seen: 0, hits: [], last: null };
      E.uartHist.forEach(function (l) {
        if (l.n <= d.seen || l.t < st.start) return;
        d.seen = l.n;
        var m = re.exec(l.s);
        if (!m) { if (l.s.trim()) d.lastBad = l.s; return; }
        d.lastBad = null;
        var v = Number(m[1].replace(",", ".")), cands = valuesBetween(h, l.t - 900, l.t).map(function (x) { return expected(comp.type, c.expect, x); });
        var hit = cands.filter(function (e) { return Math.abs(v - e) <= c.tol; })[0];
        d.last = { v: v, e: cands[cands.length - 1] };
        if (hit !== undefined) d.hits.push(hit);
      });
      var spread = d.hits.length ? Math.max.apply(null, d.hits) - Math.min.apply(null, d.hits) : 0;
      if (d.hits.length >= c.n && spread >= c.spread) return { ok: true };
      if (d.lastBad) return { ok: false, warn: true, det: formatDet(d.lastBad, c.format) };
      if (!d.last) return { ok: false, det: "Aucune ligne de mesure reçue." };
      var good = Math.abs(d.last.v - d.last.e) <= c.tol;
      // Valeur affichee quand l'ADC renvoie 0 : il mesure sans doute une autre entree, non branchee.
      var zero = c.expect === "temperature" ? -50 : 0, adc = cur.cubemx && cur.cubemx.adc;
      var zeroHint = !good && adc && Math.abs(d.last.v - zero) <= c.tol && Math.abs(d.last.e - zero) > 3 * c.tol ?
        " L'ADC renvoie 0 : il mesure sans doute une autre entrée. Dans CubeMX, ADC1 : ne coche que IN" + adc.channel + " (" + adc.pin + ")." : "";
      return { ok: false, warn: !good, det: "Dernière valeur : " + fmt(d.last.v) + " — attendu ≈ " + fmt(d.last.e) + "." + zeroHint + (good ? " Bouge le curseur pour essayer une autre valeur." : "") };
    },
    when: function (c) {
      var d = st.data[c._i] = st.data[c._i] || { on: false, off: false, bad: "" }, h = trackValue(c.comp, c.field), t = now();
      if (!h.length) return { ok: false, det: "Composant absent : recommence l'exercice." };
      var v = h[h.length - 1].v, age = t - h[h.length - 1].t, lv = level(c.pin);
      if (age >= 700 && v > c.above + c.margin) { if (lv === 1) { d.on = true; d.bad = ""; } else if (age > 2000) d.bad = "Au-dessus de " + c.above + ", mais " + c.pin + " est à 0."; }
      if (age >= 700 && v < c.above - c.margin) { if (lv === 0) { d.off = true; d.bad = ""; } else if (age > 2000) d.bad = "En dessous de " + c.above + ", mais " + c.pin + " est à 1."; }
      if (d.on && d.off) return { ok: true };
      return { ok: false, warn: !!d.bad, det: d.bad || (d.on ? "Passe maintenant en dessous de " + c.above + "." : d.off ? "Passe maintenant au-dessus de " + c.above + "." : "Règle le curseur au-dessus puis en dessous de " + c.above + ".") };
    },
    colors: function (c) {
      var seq = stable((E.colorHist[c.comp] || []).filter(function (x) { return x.t >= st.start - 60000; }), 150, "c");
      seq = seq.filter(function (x) { return x.t + x.dur >= st.start; });
      var k = c.order.length;
      for (var i = 0; i + k < seq.length; i++) {
        var okSeq = true;
        for (var j = 0; j < k && okSeq; j++) {
          var e = seq[i + j], r = c.ms[c.order[j]];
          okSeq = e.v === c.order[j] && e.dur >= r[0] && e.dur <= r[1];
        }
        if (okSeq && seq[i + k].v === c.order[0]) return { ok: true };
      }
      var tail = seq.slice(-4).map(function (x, n, a) { return COLOR_LABEL[x.v] + (n < a.length - 1 ? " " + (x.dur / 1000).toFixed(1) + " s" : ""); });
      return { ok: false, det: tail.length ? "Vu : " + tail.join(" → ") : "La LED RGB ne s'est pas encore allumée." };
    },
    digits: function (c) {
      var seq = stable(E.digitHist[c.comp] || [], 80, "d").filter(function (x) { return x.t + x.dur >= st.start; }), run = 1, best = seq.length ? 1 : 0;
      for (var i = 1; i < seq.length; i++) {
        run = seq[i].v >= 0 && seq[i].v === (seq[i - 1].v + 1) % 10 ? run + 1 : 1;
        best = Math.max(best, run);
      }
      if (best >= c.run) return { ok: true };
      var tail = seq.slice(-6).map(function (x) { return x.v < 0 ? "?" : x.v; });
      return { ok: false, det: tail.length ? "Vu : " + tail.join(" → ") + " (" + best + " / " + c.run + " dans l'ordre)" : "L'afficheur est éteint." };
    },
    digitReset: function (c) {
      var hist = E.digitHist[c.comp] || [], t = now(), okCount = 0, lastRes = null;
      function digitAt(t1) { var d = null; hist.forEach(function (x) { if (x.t <= t1) d = x.d; }); return d; }
      presses(c.btn, st.start).forEach(function (p) {
        var before = digitAt(p.t - 10);
        if (before === null || before < 1 || before > 7 || t < p.t + 700) return;
        var zero = hist.some(function (x) { return x.t >= p.t && x.t <= p.t + 700 && x.d === 0; }) || digitAt(p.t + 700) === 0;
        lastRes = zero;
        if (zero) okCount++;
      });
      if (okCount >= c.n) return { ok: true };
      return { ok: false, warn: lastRes === false, det: (lastRes === false ? "Le dernier appui n'a pas affiché 0. " : "") + "Appuie quand l'afficheur montre 1 à 7 (" + okCount + " / " + c.n + ")." };
    }
  };

  function evaluate() {
    if (!cur || !st) return null;
    // Programme (re)demarre (Redemarrer, nouveau .elf, montage recharge) : on ne juge que le programme en cours.
    var rs = E.runStart();
    if (rs !== st.run) {
      st.run = rs;
      if (rs > st.start) { st.start = rs; st.passed = {}; st.data = {}; st.vals = {}; st.won = false; }
    }
    var list = checksOf(cur), progOk = false;
    return list.map(function (c, i) {
      c._i = i;
      var r;
      if (!LIVE[c.t] && st.passed[i]) r = { ok: true };
      else if (!LIVE[c.t] && !progOk) r = { ok: false, det: "En attente de ton programme." };
      else {
        try { r = CHECKS[c.t](c); } catch (err) { r = { ok: false, det: "Erreur de vérification : " + err.message }; }
        if (r.ok && !LIVE[c.t]) st.passed[i] = true;
      }
      if (c.t === "prog") progOk = r.ok;
      return { label: c.label, ok: r.ok, warn: !r.ok && (r.warn || LIVE[c.t]), det: r.det || "" };
    });
  }

  // Panneau de l'exercice (sur l'etabli)
  var hud = document.createElement("div");
  hud.className = "exo-hud";
  hud.hidden = true;
  hud.setAttribute("aria-live", "polite");
  $("exo-dock").appendChild(hud);
  var lastHud = "";

  function renderHud(force) {
    updateProgress();
    if (!cur) { hud.hidden = true; return; }
    var res = evaluate(), all = res.every(function (r) { return r.ok; });
    if (all && !st.won) {
      st.won = true;
      if (done.indexOf(cur.id) < 0) { done.push(cur.id); lsSet(LS_DONE, done); updateProgress(); }
      E.toast("🎉 Exercice " + cur.num + " réussi !");
    }
    var next = nextOf(cur);
    var html = "<div class='exo-hud-head'><b>Exercice " + cur.num + " · " + esc(cur.titre) + "</b>" +
      "<button class='btn ghost small' type='button' data-h='min' aria-label='Réduire'>" + (hud.classList.contains("min") ? "▸" : "▾") + "</button>" +
      "<button class='btn ghost small' type='button' data-h='quit' aria-label='Quitter l'exercice' title='Quitter l'exercice'>✕</button></div>" +
      (st.won ? "<div class='exo-win'><b>🎉 Bravo, c'est réussi !</b><br>Regarde « Pour aller plus loin » dans l'énoncé" + (next ? ", ou passe à l'exercice " + next.num + "." : ".") + "</div>" : "") +
      "<ul>" + res.map(function (r) {
        return "<li class='" + (r.ok ? "ok" : r.warn ? "warn" : "") + "'><span class='ic'>" + (r.ok ? "✓" : r.warn ? "!" : "○") + "</span><span class='lb'>" + esc(r.label) + "</span>" +
          (!r.ok && r.det ? "<span class='det'>" + esc(r.det) + "</span>" : "") + "</li>";
      }).join("") + "</ul><div class='exo-hud-foot'><button class='btn small' type='button' data-h='enonce'>Énoncé</button>" +
      "<button class='btn small' type='button' data-h='reset' title='Efface les vérifications déjà validées et recommence l'observation'>↺ Revérifier</button>" +
      (st.won && next ? "<button class='btn small primary' type='button' data-h='next'>Exercice " + next.num + " →</button>" : "") + "</div>";
    if (force || html !== lastHud) { hud.innerHTML = html; lastHud = html; }
    hud.hidden = false;
  }
  hud.addEventListener("click", function (e) {
    var b = e.target.closest("[data-h]");
    if (!b) return;
    var h = b.dataset.h;
    if (h === "min") { hud.classList.toggle("min"); lsSet(LS_MIN, hud.classList.contains("min")); renderHud(true); }
    else if (h === "quit") setCurrent(null);
    else if (h === "enonce") openModal(cur);
    else if (h === "reset") { resetChecks(); renderHud(true); }
    else if (h === "next") openModal(nextOf(cur));
  });
  hud.addEventListener("pointerdown", function (e) { e.stopPropagation(); });

  function updateProgress() {
    var p = $("exo-progress");
    if (p) p.textContent = DATA ? done.length + "/" + DATA.exercices.length : "";
  }

  $("exo-btn").addEventListener("click", function () { openModal(null); });

  // Chargement
  fetch("exercices/exercices.json", { cache: "no-store" }).then(function (r) {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }).then(function (data) {
    DATA = data;
    if (lsGet(LS_MIN, false)) hud.classList.add("min");
    var saved = byId(lsGet(LS_CUR, null));
    if (saved) { cur = saved; resetChecks(); document.body.classList.add("exo-on"); }
    renderHud(true);
    setInterval(function () { if (cur) renderHud(false); }, 250);
  }).catch(function () { E.toast("Impossible de charger exercices/exercices.json.", true); });
})();
