// Panelada na web: para quem usa iPhone (ou computador).
// Assistir às aulas da panela, marcar lances junto com a turma, subir aulas e ver as paneladas.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut,
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, collection, query, orderBy, limit, onSnapshot,
  addDoc, updateDoc, deleteDoc, where,
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js";
import {
  getStorage, ref, uploadBytesResumable, getDownloadURL, deleteObject,
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-storage.js";
import { firebaseConfig, ADMIN_EMAIL, DIAS_NA_PANELA, MAX_UPLOAD_GB } from "./config.js";

const $app = document.getElementById("app");
const $who = document.getElementById("who");
const $sair = document.getElementById("btn-sair");

// ---------- utilidades ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
function fmt(ms) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function fmtDur(ms) {
  const min = Math.round(ms / 60000);
  return min >= 60 ? `${Math.floor(min / 60)}h${pad(min % 60)}` : `${min} min`;
}
const mb = (b) => `${Math.round((b || 0) / 1e6)} MB`;
let toastTimer;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
function view(html) {
  $app.innerHTML = html;
  window.scrollTo(0, 0);
}
const expirada = (a) => Date.now() - (a.criadoEm || 0) > DIAS_NA_PANELA * 86400000;

// ---------- Firebase ----------
if (!firebaseConfig.apiKey) {
  view(`<section class="center">
    <h1>Panela em rede</h1>
    <p class="muted">O site ainda está esperando a configuração do Firebase.</p>
  </section>`);
  throw new Error("config vazia");
}
const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
const storage = getStorage(fb);

let me = null;          // { email, name }
let membership = null;  // { admin, membros }
let unsub = [];         // listeners da tela atual
const stopAll = () => { unsub.forEach((u) => u()); unsub = []; };

function userOf(u) {
  const email = (u.email || "").toLowerCase();
  const name = (u.displayName || "").trim().split(/\s+/)[0] || email.split("@")[0];
  return { email, name };
}

onAuthStateChanged(auth, async (u) => {
  stopAll();
  if (!u) {
    me = null; membership = null;
    $who.textContent = "";
    $sair.hidden = true;
    return showLogin();
  }
  me = userOf(u);
  $who.textContent = me.email;
  $sair.hidden = false;
  view(`<section class="center"><div class="spinner"></div></section>`);
  membership = await checkMembership();
  if (!membership) return showNotMember();
  route();
});
$sair.onclick = () => signOut(auth);

async function checkMembership() {
  const cfgRef = doc(db, "panela", "config");
  try {
    const d = await getDoc(cfgRef);
    if (d.exists()) {
      const data = d.data();
      const membros = (data.membros || []).map((e) => e.toLowerCase());
      const admins = (data.admins || []).map((e) => e.toLowerCase());
      return membros.includes(me.email) ? { admin: admins.includes(me.email), membros } : null;
    }
  } catch (e) {
    if (e.code !== "permission-denied") {
      toast("Sem conexão com a panela");
      return null;
    }
  }
  // Primeira entrada do admin: cria a lista.
  if (ADMIN_EMAIL && me.email === ADMIN_EMAIL.toLowerCase()) {
    try {
      await setDoc(cfgRef, { admins: [me.email], membros: [me.email] });
      return { admin: true, membros: [me.email] };
    } catch (_) { /* sem permissão */ }
  }
  return null;
}

function showLogin() {
  view(`<section class="center">
    <img src="logo.png" alt="Logo d'A Panela" class="hero-logo">
    <h1>Entre na panela</h1>
    <p class="muted">Com a sua conta Google você assiste às aulas que a turma subiu, marca seus lances e vê as paneladas.</p>
    <button id="btn-entrar" class="primary big">Entrar com Google</button>
    <p class="tiny muted">Dica: no iPhone, toque em Compartilhar › Adicionar à Tela de Início para usar como app.</p>
    <p class="small"><a href="android.html">📱 Tem Android? Baixe o app</a></p>
  </section>`);
  document.getElementById("btn-entrar").onclick = async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      if (e.code !== "auth/popup-closed-by-user") toast("Não deu para entrar: " + (e.code || e.message));
    }
  };
}

function showNotMember() {
  view(`<section class="center">
    <img src="logo.png" alt="" class="hero-logo">
    <h1>Quase lá</h1>
    <p class="muted">Você entrou como <b>${esc(me.email)}</b>, mas esse e-mail ainda não está na lista da panela.
    Peça para o admin incluir e recarregue a página.</p>
    <button class="primary" onclick="location.reload()">Conferir de novo</button>
    <button class="ghost" id="btn-outra">Entrar com outra conta</button>
  </section>`);
  document.getElementById("btn-outra").onclick = () => signOut(auth);
}

// ---------- rotas (#/ , #/aula/ID , #/subir) ----------
window.addEventListener("hashchange", () => me && membership && route());
function route() {
  stopAll();
  const h = location.hash;
  if (h.startsWith("#/aula/")) return showAula(decodeURIComponent(h.slice(7)));
  if (h === "#/subir") return showUpload();
  return showHome();
}

// ---------- início: aulas e paneladas ----------
function showHome() {
  view(`<section class="page">
    <div class="hello">
      <h2>Olá, ${esc(me.name)}! 🍲</h2>
      <a class="primary" href="#/subir">+ Subir aula</a>
    </div>
    <h3 class="sec">Aulas na panela</h3>
    <div id="aulas" class="list"><div class="spinner"></div></div>
    <h3 class="sec">Meus pedidos</h3>
    <div id="pedidos" class="list"></div>
    <h3 class="sec">Paneladas servidas</h3>
    <div id="paneladas" class="list"></div>
    <p class="tiny muted">As aulas saem da panela depois de ${DIAS_NA_PANELA} dias.</p>
    <p class="small"><a href="android.html">📱 Baixar o app para Android</a></p>
  </section>`);

  const qa = query(collection(db, "aulas"), orderBy("criadoEm", "desc"), limit(40));
  unsub.push(onSnapshot(qa, (snap) => {
    const el = document.getElementById("aulas");
    if (!el) return;
    if (snap.empty) {
      el.innerHTML = `<p class="muted">Nenhuma aula ainda. Seja o primeiro: toque em <b>+ Subir aula</b>.</p>`;
      return;
    }
    el.innerHTML = snap.docs.map((d) => {
      const a = d.data();
      const pronta = a.status !== "subindo";
      const exp = expirada(a);
      const info = !pronta ? "⏳ subindo…" : exp ? "vídeo expirou" : `${fmtDur(a.duracaoMs || 0)} · ${mb(a.bytes)}`;
      const can = a.autorEmail === me.email || membership.admin;
      return `<article class="card">
        <a class="card-main" ${pronta && !exp ? `href="#/aula/${encodeURIComponent(d.id)}"` : ""}>
          <b>${esc(a.titulo)}</b>
          <span class="muted small">por ${esc(a.autorNome)} · ${esc(a.data || "")}</span>
          <span class="small">${info}</span>
        </a>
        ${can ? `<button class="ghost small" data-del-aula="${esc(d.id)}" data-video="${esc(a.video || "")}" aria-label="Tirar da panela">🗑</button>` : ""}
      </article>`;
    }).join("");
    el.querySelectorAll("[data-del-aula]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm("Tirar esta aula da panela? O vídeo e os lances somem para todo mundo.")) return;
        try {
          if (b.dataset.video) await deleteObject(ref(storage, b.dataset.video)).catch(() => {});
          await deleteDoc(doc(db, "aulas", b.dataset.delAula));
          toast("Aula tirada da panela");
        } catch (e) { toast("Não apagou: " + e.code); }
      };
    });
  }, (e) => toast("Erro ao ler aulas: " + e.code)));

  const qm = query(collection(db, "pedidos"), where("autorEmail", "==", me.email));
  unsub.push(onSnapshot(qm, (snap) => {
    const el = document.getElementById("pedidos");
    if (!el) return;
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((x, y) => (y.criadoEm || 0) - (x.criadoEm || 0)).slice(0, 10);
    if (!list.length) {
      el.innerHTML = `<p class="muted">Abra uma aula, marque seus lances e toque em <b>🍲 Pedir minha panelada</b>. Um celular Android da turma cozinha e ela aparece aqui.</p>`;
      return;
    }
    el.innerHTML = list.map((p) => {
      const abandonado = p.status === "cozinhando" && Date.now() - (p.atualizadoEm || 0) > 45 * 60000;
      const st = p.status === "pronta" ? "✅ pronta!"
        : p.status === "erro" ? `⚠️ não saiu: ${esc((p.erro || "").slice(0, 80))}`
        : abandonado ? "⏳ parou no meio, voltou para a fila"
        : p.status === "cozinhando" ? `🔥 ${esc(p.cozinheiroNome || "alguém")} está cozinhando · ${p.progresso || 0}%`
        : "⏳ na fila: sai quando um Android da turma com essa aula estiver com internet";
      const acao = p.status === "pronta" && p.video ? `<button class="primary small" data-ver="${esc(p.video)}">▶ Assistir</button>`
        : p.status === "erro" ? `<button class="ghost small" data-again="${esc(p.id)}">Pedir de novo</button>`
        : p.status === "aguardando" ? `<button class="ghost small" data-cancel="${esc(p.id)}">Cancelar</button>` : "";
      return `<article class="card">
        <div class="card-main">
          <b>${esc(p.titulo)}</b>
          <span class="muted small">${esc(p.aulaTitulo)} · ${(p.lances || []).length} lances</span>
          <span class="small">${st}</span>
        </div>
        ${acao}
      </article>`;
    }).join("");
    el.querySelectorAll("[data-ver]").forEach((b) => {
      b.onclick = async () => {
        try { openPlayer(await getDownloadURL(ref(storage, b.dataset.ver))); } catch (_) { toast("Vídeo indisponível"); }
      };
    });
    el.querySelectorAll("[data-again]").forEach((b) => {
      b.onclick = () => updateDoc(doc(db, "pedidos", b.dataset.again), { status: "aguardando", erro: "", progresso: 0, atualizadoEm: Date.now() })
        .then(() => toast("Pedido de volta na fila")).catch((e) => toast(e.code));
    });
    el.querySelectorAll("[data-cancel]").forEach((b) => {
      b.onclick = () => { if (confirm("Cancelar este pedido?")) deleteDoc(doc(db, "pedidos", b.dataset.cancel)).catch((e) => toast(e.code)); };
    });
  }, (e) => toast("Erro ao ler pedidos: " + e.code)));

  const qp = query(collection(db, "paneladas"), orderBy("criadoEm", "desc"), limit(30));
  unsub.push(onSnapshot(qp, (snap) => {
    const el = document.getElementById("paneladas");
    if (!el) return;
    if (snap.empty) {
      el.innerHTML = `<p class="muted">Quando alguém servir uma panelada no app e mandar para a panela, ela aparece aqui.</p>`;
      return;
    }
    el.innerHTML = snap.docs.map((d) => {
      const p = d.data();
      const dt = new Date(p.criadoEm || 0);
      return `<article class="card">
        <button class="card-main" data-play="${esc(p.video)}">
          <b>${esc(p.titulo)}</b>
          <span class="muted small">por ${esc(p.autorNome)} · ${pad(dt.getDate())}/${pad(dt.getMonth() + 1)} · ${mb(p.bytes)}</span>
        </button>
        <button class="ghost small" data-play="${esc(p.video)}" aria-label="Assistir">▶</button>
      </article>`;
    }).join("");
    el.querySelectorAll("[data-play]").forEach((b) => {
      b.onclick = async () => {
        try {
          const url = await getDownloadURL(ref(storage, b.dataset.play));
          openPlayer(url);
        } catch (_) { toast("Vídeo indisponível"); }
      };
    });
  }));
}

function openPlayer(url) {
  const ov = document.createElement("div");
  ov.className = "overlay";
  ov.innerHTML = `<div class="overlay-box">
    <video src="${esc(url)}" controls playsinline autoplay></video>
    <div class="row">
      <a class="ghost" href="${esc(url)}" target="_blank" rel="noopener">Abrir / salvar</a>
      <button class="primary" id="ov-fechar">Fechar</button>
    </div>
    <p class="tiny muted">Para salvar no iPhone: Abrir › Compartilhar › Salvar vídeo.</p>
  </div>`;
  document.body.appendChild(ov);
  ov.querySelector("#ov-fechar").onclick = () => ov.remove();
}

// ---------- aula: assistir e marcar lances ----------
async function showAula(id) {
  view(`<section class="center"><div class="spinner"></div></section>`);
  let a;
  try {
    const d = await getDoc(doc(db, "aulas", id));
    if (!d.exists()) { toast("Aula não encontrada"); location.hash = ""; return; }
    a = d.data();
  } catch (e) { toast("Erro: " + e.code); location.hash = ""; return; }

  let url;
  try { url = await getDownloadURL(ref(storage, a.video || `aulas/${id}.mp4`)); }
  catch (_) { toast("O vídeo desta aula não está mais disponível"); }

  const pre = Number(localStorageGet("pre", 8)), post = Number(localStorageGet("post", 3));
  view(`<section class="page aula">
    <a href="#/" class="back">‹ Aulas</a>
    <h2>${esc(a.titulo)}</h2>
    <p class="muted small">por ${esc(a.autorNome)} · ${esc(a.data || "")}</p>
    <div class="player">
      <video id="vid" ${url ? `src="${esc(url)}"` : ""} playsinline preload="metadata" controls></video>
    </div>
    <div class="clock"><span id="pos">0:00</span> / <span id="dur">${fmt(a.duracaoMs || 0)}</span></div>
    <div class="transport">
      <button data-seek="-10">−10s</button>
      <button data-seek="-3">−3s</button>
      <button id="play" class="dark">▶</button>
      <button data-seek="3">+3s</button>
      <button data-seek="10">+10s</button>
    </div>
    <button id="na-panela" class="primary huge">NA PANELA!</button>
    <p class="tiny muted center-txt">Toque logo depois da jogada: pega ${pre} s antes e ${post} s depois.
      <a href="#" id="ajustar">Ajustar</a></p>
    <div class="marks">
      <button id="ini">Início <span id="ini-t"></span></button>
      <button id="fim">Fim <span id="fim-t"></span></button>
      <button id="add" class="dark" disabled>+ Lance</button>
    </div>
    <button id="pedir" class="dark big pedir">🍲 Pedir minha panelada</button>
    <div class="filter">
      <button data-f="todos" class="on">Todos</button>
      <button data-f="meus">Meus</button>
      <button data-f="A">Nota A</button>
    </div>
    <div id="lances" class="list"></div>
  </section>`);

  const v = document.getElementById("vid");
  const $pos = document.getElementById("pos");
  const $play = document.getElementById("play");
  let stopAt = null, ini = null, fim = null, filtro = "todos", lances = [];

  v.addEventListener("loadedmetadata", () => { document.getElementById("dur").textContent = fmt(v.duration * 1000); });
  v.addEventListener("timeupdate", () => {
    $pos.textContent = fmt(v.currentTime * 1000);
    if (stopAt !== null && v.currentTime * 1000 >= stopAt) { v.pause(); stopAt = null; }
  });
  v.addEventListener("play", () => { $play.textContent = "⏸"; });
  v.addEventListener("pause", () => { $play.textContent = "▶"; });
  $play.onclick = () => (v.paused ? v.play() : v.pause());
  document.querySelectorAll("[data-seek]").forEach((b) => {
    b.onclick = () => { v.currentTime = Math.max(0, v.currentTime + Number(b.dataset.seek)); };
  });
  const nowMs = () => Math.round(v.currentTime * 1000);
  const durMs = () => (isFinite(v.duration) ? Math.round(v.duration * 1000) : a.duracaoMs || Infinity);

  const lancesCol = collection(db, "aulas", id, "lances");
  async function addLance(inicioMs, fimMs, nome, nota = null) {
    try {
      await addDoc(lancesCol, {
        inicioMs, fimMs, nome, nota, autorEmail: me.email, autorNome: me.name, origem: "web", criadoEm: Date.now(),
      });
    } catch (e) { toast("Não salvou: " + e.code); }
  }
  const nextName = () => `Lance ${lances.filter((l) => l.autorEmail === me.email).length + 1}`;

  document.getElementById("na-panela").onclick = () => {
    const p = nowMs();
    const s = Math.max(0, p - pre * 1000), e = Math.min(durMs(), p + post * 1000);
    if (e - s < 300) return;
    const nome = nextName();
    addLance(s, e, nome);
    toast(`${nome} na panela! (${fmt(s)} → ${fmt(e)})`);
  };
  document.getElementById("ajustar").onclick = (ev) => {
    ev.preventDefault();
    const r = prompt("Segundos antes e depois (ex.: 8 3)", `${pre} ${post}`);
    const m = r && r.match(/(\d+)\D+(\d+)/);
    if (m) { localStorageSet("pre", m[1]); localStorageSet("post", m[2]); route(); }
  };
  const $add = document.getElementById("add");
  const refreshMarks = () => {
    document.getElementById("ini-t").textContent = ini !== null ? fmt(ini) : "";
    document.getElementById("fim-t").textContent = fim !== null ? fmt(fim) : "";
    $add.disabled = !(ini !== null && fim !== null && fim - ini >= 300);
  };
  document.getElementById("ini").onclick = () => { ini = nowMs(); if (fim !== null && fim <= ini) fim = null; refreshMarks(); };
  document.getElementById("fim").onclick = () => {
    const p = nowMs();
    if (ini === null || p > ini) { fim = p; refreshMarks(); } else toast("O fim precisa ser depois do início");
  };
  $add.onclick = () => { addLance(ini, fim, nextName()); ini = fim = null; refreshMarks(); };

  document.getElementById("pedir").onclick = () => openPedido();

  function openPedido() {
    const grupos = [
      ["meus", "Só os meus lances", (l) => l.autorEmail === me.email],
      ["A", "Nota A (de todos)", (l) => l.nota === "A"],
      ["AB", "Notas A e B (de todos)", (l) => l.nota === "A" || l.nota === "B"],
      ["todos", "Todos os lances da aula", () => true],
    ];
    const durOf = (ls) => ls.reduce((t, l) => t + (l.fimMs - l.inicioMs), 0);
    const ov = document.createElement("div");
    ov.className = "overlay";
    ov.innerHTML = `<div class="overlay-box">
      <h2>Pedir minha panelada</h2>
      <p class="small muted">Escolha os lances. Um celular Android da turma que tem esta aula monta a panelada (com abertura, transições e o logo) e ela aparece em <b>Meus pedidos</b>.</p>
      <div class="opts">${grupos.map(([k, t, f], i) => {
        const ls = lances.filter(f);
        return `<label class="opt"><input type="radio" name="grp" value="${k}" ${i === 0 ? "checked" : ""} ${ls.length ? "" : "disabled"}>
          <span><b>${t}</b><br><span class="small muted">${ls.length} lances · ${fmt(durOf(ls))}</span></span></label>`;
      }).join("")}</div>
      <label class="field">Nome da panelada
        <input type="text" id="ped-titulo" value="Panelada de ${esc(me.name)} · ${esc(a.titulo)}">
      </label>
      <p id="ped-aviso" class="small muted"></p>
      <div class="row">
        <button class="ghost" id="ped-cancelar">Cancelar</button>
        <button class="primary" id="ped-ok">Pedir</button>
      </div>
    </div>`;
    document.body.appendChild(ov);
    const escolhidos = () => {
      const k = ov.querySelector("input[name=grp]:checked")?.value;
      const g = grupos.find((x) => x[0] === k);
      return g ? lances.filter(g[2]).sort((x, y) => x.inicioMs - y.inicioMs) : [];
    };
    const aviso = () => {
      const ls = escolhidos();
      const msg = !ls.length ? "Nenhum lance neste grupo. Marque alguns com o NA PANELA!"
        : ls.length > 40 ? "Máximo de 40 lances por pedido: escolha um grupo menor."
        : durOf(ls) > 10 * 60000 ? "Passa de 10 minutos: escolha um grupo menor." : "";
      ov.querySelector("#ped-aviso").textContent = msg;
      ov.querySelector("#ped-ok").disabled = !!msg;
    };
    ov.querySelectorAll("input[name=grp]").forEach((r) => { r.onchange = aviso; });
    aviso();
    ov.querySelector("#ped-cancelar").onclick = () => ov.remove();
    ov.querySelector("#ped-ok").onclick = async () => {
      const ls = escolhidos();
      const titulo = ov.querySelector("#ped-titulo").value.trim() || `Panelada de ${me.name}`;
      ov.querySelector("#ped-ok").disabled = true;
      try {
        await addDoc(collection(db, "pedidos"), {
          aulaId: id, aulaTitulo: a.titulo || "Aula", titulo,
          autorEmail: me.email, autorNome: me.name, status: "aguardando", progresso: 0, erro: "",
          lances: ls.map((l) => ({ inicioMs: l.inicioMs, fimMs: l.fimMs, nome: l.nome || "Lance", nota: l.nota || null, origem: l.origem || "web" })),
          criadoEm: Date.now(), atualizadoEm: Date.now(),
        });
        ov.remove();
        toast("Pedido feito! 🍲 Acompanhe em Meus pedidos.");
      } catch (e) {
        toast("Não deu para pedir: " + e.code);
        ov.querySelector("#ped-ok").disabled = false;
      }
    };
  }

  document.querySelectorAll("[data-f]").forEach((b) => {
    b.onclick = () => {
      filtro = b.dataset.f;
      document.querySelectorAll("[data-f]").forEach((x) => x.classList.toggle("on", x === b));
      render();
    };
  });

  function render() {
    const el = document.getElementById("lances");
    if (!el) return;
    const list = lances.filter((l) => filtro === "todos" || (filtro === "meus" ? l.autorEmail === me.email : l.nota === filtro));
    if (!list.length) {
      el.innerHTML = `<p class="muted">${lances.length ? "Nenhum lance neste filtro." : "Ninguém marcou lances ainda. Use o NA PANELA!"}</p>`;
      return;
    }
    el.innerHTML = list.map((l) => {
      const mine = l.autorEmail === me.email || membership.admin;
      const notas = ["A", "B", "C"].map((n) =>
        `<button class="nota ${l.nota === n ? "on" : ""}" ${mine ? `data-nota="${n}" data-id="${esc(l.id)}"` : "disabled"}>${n}</button>`
      ).join("");
      return `<article class="lance">
        <button class="play-l" data-ini="${l.inicioMs}" data-fim="${l.fimMs}" aria-label="Assistir">▶</button>
        <div class="lance-txt">
          <b ${mine ? `data-ren="${esc(l.id)}"` : ""}>${esc(l.nome)}</b>
          <span class="small muted">${fmt(l.inicioMs)} → ${fmt(l.fimMs)} · ${esc(l.autorNome)}${l.origem === "som" ? " · ✨" : l.origem === "foto" ? " · 📸" : ""}</span>
        </div>
        <div class="notas">${notas}</div>
        ${mine ? `<button class="ghost small" data-del="${esc(l.id)}" aria-label="Apagar">🗑</button>` : ""}
      </article>`;
    }).join("");
    el.querySelectorAll("[data-ini]").forEach((b) => {
      b.onclick = () => {
        v.currentTime = Number(b.dataset.ini) / 1000;
        stopAt = Number(b.dataset.fim);
        v.play();
        v.scrollIntoView({ behavior: "smooth", block: "center" });
      };
    });
    el.querySelectorAll("[data-nota]").forEach((b) => {
      b.onclick = () => {
        const l = lances.find((x) => x.id === b.dataset.id);
        const nota = l && l.nota === b.dataset.nota ? null : b.dataset.nota;
        updateDoc(doc(lancesCol, b.dataset.id), { nota }).catch((e) => toast("Não salvou: " + e.code));
      };
    });
    el.querySelectorAll("[data-ren]").forEach((b) => {
      b.onclick = () => {
        const l = lances.find((x) => x.id === b.dataset.ren);
        const nome = prompt("Nome do lance", l?.nome || "");
        if (nome && nome.trim()) updateDoc(doc(lancesCol, b.dataset.ren), { nome: nome.trim() }).catch((e) => toast(e.code));
      };
    });
    el.querySelectorAll("[data-del]").forEach((b) => {
      b.onclick = () => {
        if (confirm("Apagar este lance?")) deleteDoc(doc(lancesCol, b.dataset.del)).catch((e) => toast(e.code));
      };
    });
  }

  unsub.push(onSnapshot(query(lancesCol, orderBy("inicioMs")), (snap) => {
    lances = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (e) => toast("Erro ao ler lances: " + e.code)));
  unsub.push(() => { v.pause(); v.removeAttribute("src"); v.load(); });
}

function localStorageGet(k, def) { try { return localStorage.getItem("panelada_" + k) ?? def; } catch (_) { return def; } }
function localStorageSet(k, val) { try { localStorage.setItem("panelada_" + k, val); } catch (_) { /* ignora */ } }

// ---------- subir aula ----------
function showUpload() {
  const hoje = new Date();
  const data = `${pad(hoje.getDate())}/${pad(hoje.getMonth() + 1)}/${hoje.getFullYear()}`;
  view(`<section class="page">
    <a href="#/" class="back">‹ Aulas</a>
    <h2>Subir aula para a panela</h2>
    <label class="field">Vídeo da aula
      <input type="file" id="arquivo" accept="video/*">
    </label>
    <label class="field">Nome que a turma vai ver
      <input type="text" id="titulo" value="Aula ${pad(hoje.getHours())}:${pad(hoje.getMinutes())} · ${data.slice(0, 5)}">
    </label>
    <p id="info" class="small muted"></p>
    <div class="box">
      <b>Antes de subir</b>
      <ul class="small">
        <li>Use Wi-Fi e deixe esta tela aberta até terminar: o iPhone pausa o envio se a tela apagar.</li>
        <li>Para o arquivo ficar menor, grave em 1080p (Ajustes › Câmera › Gravar Vídeo) e suba só o trecho da aula. Limite: ${MAX_UPLOAD_GB} GB.</li>
      </ul>
    </div>
    <button id="enviar" class="primary big" disabled>Subir</button>
    <div id="progresso" hidden>
      <div class="bar"><div id="barra"></div></div>
      <p id="ptxt" class="small"></p>
      <button id="cancelar" class="ghost">Cancelar</button>
    </div>
  </section>`);

  const $f = document.getElementById("arquivo");
  const $go = document.getElementById("enviar");
  const $info = document.getElementById("info");
  let file = null, durMs = 0;
  $f.onchange = () => {
    file = $f.files[0] || null;
    durMs = 0;
    if (!file) { $go.disabled = true; $info.textContent = ""; return; }
    const gb = file.size / 1e9;
    if (gb > MAX_UPLOAD_GB) {
      $info.textContent = `Esse vídeo tem ${gb.toFixed(1)} GB: passa do limite de ${MAX_UPLOAD_GB} GB. Corte só a aula ou grave em 1080p.`;
      $go.disabled = true;
      return;
    }
    $info.textContent = `${file.name} · ${gb >= 1 ? gb.toFixed(1) + " GB" : mb(file.size)}`;
    const tmp = document.createElement("video");
    tmp.preload = "metadata";
    tmp.onloadedmetadata = () => {
      durMs = Math.round(tmp.duration * 1000);
      $info.textContent += ` · ${fmtDur(durMs)}`;
      URL.revokeObjectURL(tmp.src);
    };
    tmp.src = URL.createObjectURL(file);
    $go.disabled = false;
  };

  $go.onclick = async () => {
    if (!file) return;
    const titulo = document.getElementById("titulo").value.trim() || "Aula";
    $go.disabled = true;
    $f.disabled = true;
    document.getElementById("progresso").hidden = false;
    let aulaRef;
    try {
      aulaRef = await addDoc(collection(db, "aulas"), {
        titulo, data, autorEmail: me.email, autorNome: me.name, status: "subindo",
        bytes: file.size, duracaoMs: durMs, criadoEm: Date.now(), video: "",
      });
    } catch (e) { toast("Não deu para começar: " + e.code); $go.disabled = false; $f.disabled = false; return; }
    const path = `aulas/${aulaRef.id}.mp4`;
    await updateDoc(aulaRef, { video: path }).catch(() => {});
    const task = uploadBytesResumable(ref(storage, path), file, {
      contentType: file.type || "video/mp4",
      customMetadata: { autor: me.email },
    });
    document.getElementById("cancelar").onclick = () => task.cancel();
    task.on("state_changed", (s) => {
      const f = s.totalBytes ? s.bytesTransferred / s.totalBytes : 0;
      document.getElementById("barra").style.width = `${(f * 100).toFixed(1)}%`;
      document.getElementById("ptxt").textContent = `Enviando… ${(f * 100).toFixed(0)}% (${mb(s.bytesTransferred)} de ${mb(s.totalBytes)})`;
    }, async (e) => {
      await deleteDoc(aulaRef).catch(() => {});
      toast(e.code === "storage/canceled" ? "Envio cancelado" : "O envio parou: " + e.code);
      route();
    }, async () => {
      await updateDoc(aulaRef, { status: "pronta", criadoEm: Date.now() });
      toast("Aula na panela! 🍲 A turma já pode marcar os lances.");
      location.hash = `#/aula/${aulaRef.id}`;
    });
  };
}
