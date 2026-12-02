"use strict";
/* ============================================================
   Page: R console — real R, offline, laid out like RStudio:
     scripts in tabs (top left) · console (bottom left)
     Environment · Plots · Help · Data · Files (right)
   Scripts are kept in this browser (open tabs, their text and which
   file each one is saved to). The Files tab manages the R session's
   files: folders, new files, upload, download, rename, copy, move,
   delete; the home folder is kept in the browser too (session.js).
   The R session itself lives in js/r/session.js and survives
   leaving the page. Every "In R" box on the other pages has a
   "Run in R" button that brings its code here and runs it.
   ============================================================ */
const R_SCRIPT_KEY = "probest-r-script";     // the single script of earlier versions (read once, then the tabs)
const R_TABS_KEY = "probest-r-tabs";
let rInbox = null;              // code sent by a "Run in R" button, run when the page opens

/* Script tabs: [{ id, name, path, text, saved }]. path: the file it is saved to (null: not saved yet);
   saved: the text as last saved (or opened), to tell whether it has changes. */
const RTabs = (() => {
  let list = null, active = 0, counter = 0;
  function load(){
    if (list) return;
    try { const d = JSON.parse(store.get(R_TABS_KEY)); if (d && d.list && d.list.length){ list = d.list; active = d.active; counter = d.counter || 0; } } catch (e){}
    if (!list){
      const old = store.get(R_SCRIPT_KEY), text = old ?? t("r.starter");
      list = [{ id: 1, name: null, n: 1, path: null, text, saved: old == null ? text : "" }]; active = 1; counter = 1;
    }
    if (!list.some(x => x.id === active)) active = list[0].id;
  }
  const save = () => store.set(R_TABS_KEY, JSON.stringify({ list, active, counter }));
  return {
    get list(){ load(); return list; },
    get active(){ load(); return list.find(x => x.id === active); },
    set active(id){ active = id; save(); },
    add(tab){ load(); counter++; const x = { id: Date.now() + counter, n: counter, name: null, path: null, text: "", saved: "", ...tab }; list.push(x); active = x.id; save(); return x; },
    remove(id){ load(); const i = list.findIndex(x => x.id === id); list.splice(i, 1); if (!list.length) this.add({}); else if (active === id) active = list[Math.max(0, i - 1)].id; save(); },
    save,
    title: x => x.path ? RSession.baseName(x.path) : (x.name || t("r.untitled", { n: x.n })),
    dirty: x => x.path ? x.text !== x.saved : x.text.trim() !== "" && x.text !== x.saved,
  };
})();

/* Called by the "Run in R" buttons (ui.js). */
function openInR(code){
  rInbox = code;
  if (currentId() === "r") PAGES.r.runInbox();
  else location.hash = "#/r";
}

/* R and webR versions, from the packed R block (build.js writes them there). The block is at
   the end of the page, so while the page is still loading the versions of vendor/webr are shown;
   paintStatus() puts in the packed ones once R starts. */
function rVersions(){
  const el = document.getElementById("r-pack");
  return { r: el ? el.dataset.r : "4.6.0", webr: el ? el.dataset.webr : "0.6.0" };
}

PAGES.r = function RPage(root){
  const ui = RPage.ui || (RPage.ui = { tab: "env", help: null, view: null, helpBack: [] });

  root.innerHTML = `
  <div class="page page-r">
    <header class="page-head r-head">
      <h1>${t("nav.r")}</h1>
      <span class="r-status" id="rStatus" role="status"></span>
      <span class="r-head-actions">
        <button class="btn danger" id="rStop" type="button" title="${t("r.stopTitle")}" hidden>■ ${t("r.stop")}</button>
        <button class="btn" id="rRestart" type="button" title="${t("r.restartTitle")}">${t("r.restart")}</button>
      </span>
    </header>

    <div class="r-missing" id="rMissing" hidden></div>

    <section class="rw" id="rw">
      <div class="rw-pane rw-script">
        <div class="ed-tabs" id="edTabs" role="tablist" aria-label="${t("r.scripts")}"></div>
        <div class="rw-bar ed-bar">
          <span class="rw-actions ed-file-actions">
            <button class="btn" id="edOpen" type="button" title="${t("r.openTitle")}">${t("r.open")}</button>
            <button class="btn" id="edSave" type="button" title="${t("r.saveTitle")} (Ctrl+S)">${t("r.save")}</button>
            <button class="btn" id="edSaveAs" type="button">${t("r.saveAs")}</button>
            <button class="btn" id="edDown" type="button" title="${t("r.downloadTitle")}">${t("r.download")}</button>
          </span>
          <span class="rw-actions">
            <button class="btn primary" id="edRun" type="button" title="Ctrl+Enter">${t("r.run")}</button>
            <button class="btn" id="edRunAll" type="button" title="Ctrl+Shift+Enter">${t("r.runAll")}</button>
          </span>
          <input type="file" id="edFile" hidden>
        </div>
        <div class="rw-ed" id="ed"></div>
      </div>

      <div class="rw-pane rw-console">
        <div class="rw-bar">
          <span class="rw-title">${t("r.console")}</span>
          <span class="rw-cwd" id="conCwd"></span>
          <span class="rw-actions"><button class="btn" id="conClear" type="button" title="Ctrl+L">${t("r.clear")}</button></span>
        </div>
        <div class="con" id="con">
          <div class="con-out" id="conOut" aria-live="polite"></div>
          <div class="con-in"><span class="con-prompt" id="conPrompt">&gt;</span><textarea id="conIn" rows="1" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="${t("r.consoleInput")}"></textarea></div>
        </div>
      </div>

      <div class="rw-pane rw-side">
        <div class="rw-bar rw-tabs" role="tablist">
          ${["env", "plots", "help", "data", "files", "packages"].map(k => `<button role="tab" type="button" data-tab="${k}" aria-selected="false">${t("r.tab." + k)}</button>`).join("")}
        </div>
        <div class="rw-tab" data-panel="env" id="envPanel"></div>
        <div class="rw-tab" data-panel="plots">
          <div class="rw-subbar">
            <button class="icon-btn" id="plPrev" type="button" aria-label="${t("r.prevPlot")}">‹</button>
            <span class="pl-count" id="plCount"></span>
            <button class="icon-btn" id="plNext" type="button" aria-label="${t("r.nextPlot")}">›</button>
            <span class="rw-actions">
              <button class="btn" id="plZoom" type="button">${t("r.zoom")}</button>
              <button class="btn" id="plSave" type="button">${t("r.savePng")}</button>
              <button class="btn" id="plClear" type="button">${t("r.clearPlots")}</button>
            </span>
          </div>
          <div class="pl-pick" id="plPick" role="status" hidden><span id="plPickMsg"></span><button class="btn primary" id="plPickDone" type="button">${t("r.pick.finish")}</button></div>
          <div class="pl-area" id="plArea"><canvas id="plCanvas" hidden></canvas><p class="rw-empty" id="plEmpty">${t("r.noPlots")}</p></div>
        </div>
        <div class="rw-tab" data-panel="help">
          <form class="rw-subbar" id="helpForm">
            <button class="icon-btn" id="helpBack" type="button" aria-label="${t("r.back")}">‹</button>
            <input class="r-field" id="helpQ" type="search" placeholder="${t("r.helpSearch")}" aria-label="${t("r.helpSearch")}" autocomplete="off" spellcheck="false">
          </form>
          <div class="help-body" id="helpBody"></div>
        </div>
        <div class="rw-tab" data-panel="data">
          <div class="rw-subbar data-bar" id="dataBar" hidden>
            <span class="data-title" id="dataHead"></span>
            <span class="rw-actions">
              <button class="icon-btn" id="dvFirst" type="button" aria-label="${t("r.dv.first")}" title="${t("r.dv.first")}">«</button>
              <button class="icon-btn" id="dvPrev" type="button" aria-label="${t("r.dv.prev")}" title="${t("r.dv.prev")}">‹</button>
              <span class="dv-rows" id="dvRows"></span>
              <button class="icon-btn" id="dvNext" type="button" aria-label="${t("r.dv.next")}" title="${t("r.dv.next")}">›</button>
              <button class="icon-btn" id="dvLast" type="button" aria-label="${t("r.dv.last")}" title="${t("r.dv.last")}">»</button>
            </span>
          </div>
          <div class="data-body" id="dataBody"></div>
        </div>
        <div class="rw-tab" data-panel="files">
          <div class="rw-subbar fl-bar">
            <button class="btn" id="flNewDir" type="button">${t("r.fl.newFolder")}</button>
            <button class="btn" id="flNewFile" type="button" aria-haspopup="menu">${t("r.fl.newFile")} ▾</button>
            <button class="btn" id="flUpload" type="button">${t("r.upload")}</button>
            <button class="btn" id="flDelete" type="button">${t("r.delete")}</button>
            <button class="btn" id="flRename" type="button">${t("r.fl.rename")}</button>
            <button class="btn" id="flMore" type="button" aria-haspopup="menu">${t("r.fl.more")} ▾</button>
            <input type="file" id="fileIn" multiple hidden>
          </div>
          <div class="fl-path">
            <nav class="fl-crumbs" id="flPath" aria-label="${t("r.fl.path")}"></nav>
            <button class="icon-btn fl-refresh" id="flRefresh" type="button" aria-label="${t("r.fl.refresh")}" title="${t("r.fl.refresh")}">↻</button>
          </div>
          <div class="files-body" id="filesBody"></div>
          <p class="fl-foot" id="flFoot"></p>
        </div>
        <div class="rw-tab" data-panel="packages">
          <div class="rw-subbar pk-bar">
            <button class="btn" id="pkInstall" type="button">${t("r.pk.install")}</button>
            <button class="btn" id="pkFile" type="button" title="${t("r.pk.fromFileTitle")}">${t("r.pk.fromFile")}</button>
            <input class="r-field" id="pkQ" type="search" placeholder="${t("r.pk.search")}" aria-label="${t("r.pk.search")}" autocomplete="off" spellcheck="false">
            <input type="file" id="pkIn" accept=".tgz,.tar.gz,application/gzip" hidden>
          </div>
          <div class="files-body" id="pkBody"></div>
          <p class="fl-foot">${t("r.pk.foot")}</p>
        </div>
      </div>
    </section>

    <section class="sections">
      <div class="sect sect-wide">
        <h2>${t("about")}</h2>
        <p class="about" id="rAbout">${t("r.about", rVersions())}</p>
        <h3>${t("goodToKnow")}</h3>
        ${listHtml(["r.note.offline", "r.note.session", "r.note.packages", "r.note.files", "r.note.stop"].map(k => t(k)), "notes")}
      </div>
      <div class="sect sect-wide">
        <h2>${t("r.keys")}</h2>
        <table class="vars-table r-keys"><tbody>
          ${[["Ctrl+Enter", "r.key.run"], ["Ctrl+Shift+Enter", "r.key.runAll"], ["Tab", "r.key.tab"], ["↑ ↓", "r.key.history"],
             ["Ctrl+L", "r.key.clear"], ["Ctrl+Shift+C", "r.key.comment"], ["Alt+−", "r.key.assign"], ["Ctrl+Shift+M", "r.key.pipe"], ["Ctrl+S", "r.key.save"]]
            .map(([k, d]) => `<tr><td class="r-kbd"><kbd>${k}</kbd></td><td class="v-desc">${t(d)}</td></tr>`).join("")}
        </tbody></table>
      </div>
      <div class="sect sect-wide"><h2>${t("sources")}</h2>${listHtml([t("r.src.webr"), t("r.src.r")], "sources")}</div>
    </section>
  </div>`;

  const statusEl = $("#rStatus", root), conOut = $("#conOut", root), conIn = $("#conIn", root), promptEl = $("#conPrompt", root);
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  if (isMac) $$("kbd", root).forEach(k => { k.textContent = k.textContent.replace(/Ctrl/g, "⌘").replace(/Alt/g, "⌥"); });

  /* ---------- status ---------- */
  function paintStatus(){
    const st = RSession.state, busy = RSession.busy();
    const label = st === "ready" ? (RSession.pick ? t("r.pick.status") : busy ? t("r.busy") : t("r.ready")) : st === "starting" ? t("r.starting")
      : st === "failed" ? t("r.failed") : st === "closed" ? t("r.closed") : st === "none" ? t("r.none") : t("r.off");
    statusEl.textContent = label;
    statusEl.dataset.state = st === "ready" && busy ? "busy" : st;
    if (st === "ready" && RSession.versions.r){
      statusEl.title = `R ${RSession.versions.r} · webR ${RSession.versions.webr}`;
      $("#rAbout", root).textContent = t("r.about", RSession.versions);
    }
    $("#rRestart", root).hidden = st === "none";
    $("#rStop", root).hidden = !(st === "ready" && busy);
    const missing = $("#rMissing", root);
    missing.hidden = st !== "none" && st !== "failed";
    if (st === "none") missing.innerHTML = t("r.noneLong");
    if (st === "failed") missing.innerHTML = `${t("r.failedLong")} <code>${esc(RSession.error)}</code> <button class="btn" id="rRetry" type="button">${t("r.retry")}</button>`;
    promptEl.textContent = RSession.waiting && !RSession.queued ? RSession.prompt.trimEnd() : busy ? "" : ">";
  }

  /* ---------- console ---------- */
  const nearBottom = () => conOut.scrollHeight - conOut.scrollTop - conOut.clientHeight < 40;
  function lineEl(l){
    const d = document.createElement("div");
    d.className = "c-" + l.kind;
    if (l.kind === "echo") d.innerHTML = `<span class="c-ps">${esc(l.prompt || "> ")}</span>${highlightR(l.text)}`;
    else d.textContent = l.text === "" ? " " : l.text;
    return d;
  }
  function paintConsole(){
    conOut.textContent = "";
    const frag = document.createDocumentFragment();
    RSession.transcript.forEach(l => frag.appendChild(lineEl(l)));
    conOut.appendChild(frag);
    conOut.scrollTop = conOut.scrollHeight;
  }
  let histPos = -1, draft = "";
  function submit(){
    const code = conIn.value;
    conIn.value = ""; fitInput(); histPos = -1;
    if (RSession.state === "none") return;
    RSession.run(code, { history: true });
    conOut.scrollTop = conOut.scrollHeight;
  }
  function fitInput(){ conIn.style.height = "auto"; conIn.style.height = Math.min(conIn.scrollHeight, 160) + "px"; }
  conIn.addEventListener("input", fitInput);
  conIn.addEventListener("blur", () => Completion.close());
  conIn.addEventListener("keydown", async e => {
    if (Completion.key(e)){ e.preventDefault(); return; }
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Enter" && !e.shiftKey){ e.preventDefault(); submit(); return; }
    if (mod && e.key.toLowerCase() === "l"){ e.preventDefault(); clearConsole(); return; }
    if (e.key === "Escape"){ conIn.value = ""; fitInput(); return; }
    if (e.key === "Tab" && !mod){ e.preventDefault(); await Completion.complete(conIn, RSession.complete); return; }
    if (e.altKey && (e.key === "-" || e.code === "Minus")){ e.preventDefault(); typeText(conIn, " <- "); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === "m"){ e.preventDefault(); typeText(conIn, " |> "); return; }
    const h = RSession.history;
    const firstLine = !conIn.value.slice(0, conIn.selectionStart).includes("\n");
    const lastLine = !conIn.value.slice(conIn.selectionEnd).includes("\n");
    if (e.key === "ArrowUp" && firstLine && h.length){
      e.preventDefault();
      if (histPos < 0){ draft = conIn.value; histPos = h.length; }
      histPos = Math.max(0, histPos - 1); conIn.value = h[histPos]; fitInput();
    } else if (e.key === "ArrowDown" && lastLine && histPos >= 0){
      e.preventDefault();
      histPos++;
      if (histPos >= h.length){ histPos = -1; conIn.value = draft; } else conIn.value = h[histPos];
      fitInput();
    }
  });
  $("#con", root).addEventListener("mouseup", e => {
    if (!e.target.closest(".con-in") && !getSelection().toString()) conIn.focus();
  });
  function clearConsole(){ RSession.clearTranscript(); conOut.textContent = ""; }
  $("#conClear", root).addEventListener("click", clearConsole);

  /* ---------- scripts (tabs) ---------- */
  function download(name, blob){
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const edHost = $("#ed", root), editors = new Map();      // tab id → its editor (each keeps its own undo history)
  const persistSoon = (() => { let tm = 0; return () => { clearTimeout(tm); tm = setTimeout(RTabs.save, 300); }; })();
  function editorFor(tab){
    if (editors.has(tab.id)) return editors.get(tab.id);
    const box = document.createElement("div");
    box.className = "ed-page"; box.hidden = true;
    edHost.appendChild(box);
    const ed = RCodeEditor(box, {
      label: RTabs.title(tab), value: tab.text,
      onChange: v => { const was = RTabs.dirty(tab); tab.text = v; persistSoon(); if (was !== RTabs.dirty(tab)) paintTabs(); },
      onRun: code => { if (RSession.state !== "none") RSession.run(code); },
      onRunAll: code => { if (RSession.state !== "none" && code.trim()) RSession.run(code); },
      onSave: () => saveTab(tab),
      complete: RSession.complete,
    });
    ed.box = box;
    editors.set(tab.id, ed);
    return ed;
  }
  const activeEditor = () => editorFor(RTabs.active);
  function paintTabs(){
    const cur = RTabs.active;
    $("#edTabs", root).innerHTML = RTabs.list.map(x => `
      <span class="ed-tab" role="presentation" data-tab-id="${x.id}">
        <button class="ed-tab-name" type="button" role="tab" aria-selected="${x.id === cur.id}" title="${esc(x.path ? tilde(x.path) : t("r.notSaved"))}">${esc(RTabs.title(x))}${RTabs.dirty(x) ? '<span class="ed-dirty" aria-label="' + t("r.unsaved") + '">●</span>' : ""}</button>
        <button class="ed-tab-close" type="button" aria-label="${t("r.closeTab", { name: esc(RTabs.title(x)) })}" data-close="${x.id}">×</button>
      </span>`).join("") + `<button class="ed-tab-new" type="button" id="edNew" aria-label="${t("r.newScript")}" title="${t("r.newScript")}">+</button>`;
    for (const x of RTabs.list){ const ed = editorFor(x); ed.box.hidden = x.id !== cur.id; }
    for (const [id, ed] of editors) if (!RTabs.list.some(x => x.id === id)){ ed.box.remove(); editors.delete(id); }
    $("#edSave", root).disabled = RSession.state === "none";
    $("#edSaveAs", root).disabled = RSession.state === "none";
  }
  function showScript(id){ RTabs.active = id; paintTabs(); activeEditor().focus(); }
  function newScript(tab = {}){ const x = RTabs.add(tab); paintTabs(); editorFor(x).focus(); return x; }
  async function closeTab(id){
    const tab = RTabs.list.find(x => x.id === id); if (!tab) return;
    if (RTabs.dirty(tab)){
      const r = await rDialog({ title: t("r.closeUnsavedTitle", { name: RTabs.title(tab) }), message: esc(t("r.closeUnsaved")),
        buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "discard", label: t("r.dontSave"), danger: true }, { id: "save", label: t("r.save"), primary: true }] });
      if (!r || r.button === "cancel") return;
      if (r.button === "save" && !(await saveTab(tab))) return;
    }
    RTabs.remove(id); paintTabs(); activeEditor().focus();
  }
  $("#edTabs", root).addEventListener("click", e => {
    const c = e.target.closest("[data-close]");
    if (c){ closeTab(+c.dataset.close); return; }
    if (e.target.closest("#edNew")){ newScript(); return; }
    const tab = e.target.closest("[data-tab-id]");
    if (tab) showScript(+tab.dataset.tabId);
  });
  $("#edTabs", root).addEventListener("auxclick", e => { const tab = e.target.closest("[data-tab-id]"); if (e.button === 1 && tab){ e.preventDefault(); closeTab(+tab.dataset.tabId); } });

  /* A path typed by the user: relative to the folder shown in Files, "~" for home, ".." allowed. */
  const tilde = p => p === RSession.home ? "~" : p.startsWith(RSession.home + "/") ? "~" + p.slice(RSession.home.length) : p;
  function resolvePath(input, base = RSession.dir){
    let p = input.trim().replace(/\\/g, "/");
    if (p === "~" || p.startsWith("~/")) p = RSession.home + p.slice(1);
    else if (!p.startsWith("/")) p = RSession.join(base, p);
    const parts = [];
    for (const seg of p.split("/")){ if (!seg || seg === ".") continue; if (seg === "..") parts.pop(); else parts.push(seg); }
    return "/" + parts.join("/");
  }
  const badName = v => !v ? t("r.fl.needName") : /[\u0000]/.test(v) ? t("r.fl.badName") : "";
  const needR = () => RSession.state === "ready" ? false : (rAlert(t("r.fl.waitTitle"), t("r.fl.wait")), true);

  /* Save a tab to its file (asking where, the first time or with "as"). Resolves to true when saved. */
  async function saveTab(tab, as = false){
    if (needR()) return false;
    let path = tab.path;
    if (as || !path){
      const start = tab.path ? tilde(tab.path) : tilde(RSession.join(RSession.dir, (tab.name || t("r.untitled", { n: tab.n })).replace(/\.R$/i, "") + ".R"));
      const r = await rDialog({ title: t("r.saveAsTitle"), message: esc(t("r.saveAsHint")), value: start,
        buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.save"), primary: true }],
        validate: async v => badName(v) || (await RSession.isDir(resolvePath(v)) ? t("r.fl.isFolder") : "") });
      if (!r || r.button !== "ok") return false;
      path = resolvePath(r.value);
      if (path !== tab.path && await RSession.exists(path)){
        const c = await rDialog({ title: t("r.fl.replaceTitle"), message: esc(t("r.fl.replace", { name: RSession.baseName(path) })),
          buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.fl.replaceBtn"), primary: true, danger: true }] });
        if (!c || c.button !== "ok") return false;
      }
      if (!(await RSession.isDir(RSession.dirName(path)))){ await rAlert(t("r.fl.errorTitle"), t("r.fl.noFolder", { path: tilde(RSession.dirName(path)) })); return false; }
    }
    const text = editorFor(tab).value;
    const err = await RSession.writeFile(path, new TextEncoder().encode(text));
    if (err){ await rAlert(t("r.fl.errorTitle"), err); return false; }
    // another tab showing the same file now shows the saved text
    for (const x of RTabs.list) if (x !== tab && x.path === path){ x.path = null; x.saved = ""; }
    Object.assign(tab, { path, name: null, text, saved: text });
    RTabs.save(); paintTabs();
    return true;
  }
  $("#edSave", root).addEventListener("click", () => saveTab(RTabs.active));
  // Ctrl+S anywhere on the page saves the script shown (the editor handles it itself when it has the focus)
  const onSaveKey = e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s" && !e.defaultPrevented && !$(".r-dialog-back")){
      e.preventDefault(); saveTab(RTabs.active);
    }
  };
  document.addEventListener("keydown", onSaveKey);
  $("#edSaveAs", root).addEventListener("click", () => saveTab(RTabs.active, true));
  $("#edDown", root).addEventListener("click", () => {
    const x = RTabs.active, name = x.path ? RSession.baseName(x.path) : RTabs.title(x).replace(/\.R$/i, "") + ".R";
    download(name, new Blob([activeEditor().value], { type: "text/plain" }));
  });
  $("#edOpen", root).addEventListener("click", () => $("#edFile", root).click());
  $("#edFile", root).addEventListener("change", async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    const text = await f.text();
    newScript({ name: f.name, text, saved: "" });
  });
  $("#edRun", root).addEventListener("click", () => { activeEditor().runSelection(); activeEditor().focus(); });
  $("#edRunAll", root).addEventListener("click", () => { const v = activeEditor().value; if (v.trim() && RSession.state !== "none") RSession.run(v); });

  /* Open a file of the session in a script tab (or show its tab if it is open already). */
  async function openFile(path){
    const open = RTabs.list.find(x => x.path === path);
    if (open){ showScript(open.id); return; }
    const bytes = await RSession.readFile(path); if (!bytes) return;
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (e){ await rAlert(t("r.fl.errorTitle"), t("r.fl.notText", { name: RSession.baseName(path) })); return; }
    const cur = RTabs.active;
    if (!cur.path && !cur.text.trim() && RTabs.list.length === 1){       // a single empty tab: use it
      Object.assign(cur, { path, name: null, text, saved: text });
      editorFor(cur).value = text; RTabs.save(); paintTabs(); activeEditor().focus();
      return;
    }
    newScript({ path, text, saved: text });
  }

  /* ---------- tabs ---------- */
  function showTab(k){
    ui.tab = k;
    $$(".rw-tabs [data-tab]", root).forEach(b => b.setAttribute("aria-selected", b.dataset.tab === k));
    $$(".rw-tab", root).forEach(p => { p.hidden = p.dataset.panel !== k; });
    if (k === "plots") paintPlot();
    if (k === "files" && RSession.state === "ready") RSession.refreshFiles();
    if (k === "packages" && RSession.state === "ready") RSession.refreshPkgs();
  }
  $(".rw-tabs", root).addEventListener("click", e => { const b = e.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });

  /* ---------- Environment ---------- */
  function paintEnv(){
    const list = RSession.env, el = $("#envPanel", root);
    if (!list.length){ el.innerHTML = `<p class="rw-empty">${t("r.emptyEnv")}</p>`; return; }
    el.innerHTML = `<table class="r-table env-table"><thead><tr><th>${t("r.name")}</th><th>${t("r.value")}</th></tr></thead><tbody>${list.map(o => `
      <tr><td class="env-name" title="${esc(o.cls)}">${esc(o.name)}</td>
      <td class="env-val"><span class="env-desc">${esc(o.desc)}</span>${o.frame
        ? ` <button class="link-btn" type="button" data-view="${esc(o.name)}">${t("r.viewData")}</button>`
        : ` <span class="env-preview">${esc(o.value)}</span>`}</td></tr>`).join("")}</tbody></table>`;
  }
  $("#envPanel", root).addEventListener("click", e => { const b = e.target.closest("[data-view]"); if (b) RSession.view(b.dataset.view); });

  /* ---------- Plots ---------- */
  const plCanvas = $("#plCanvas", root);
  function paintPlot(){
    const plots = RSession.plots, i = RSession.plotIndex, p = plots[i];
    $("#plCount", root).textContent = plots.length ? `${i + 1} / ${plots.length}` : "";
    $("#plPrev", root).disabled = i <= 0; $("#plNext", root).disabled = i >= plots.length - 1;
    ["plZoom", "plSave", "plClear"].forEach(id => { $("#" + id, root).disabled = !plots.length; });
    const img = p && p.image;
    plCanvas.hidden = !img; $("#plEmpty", root).hidden = !!img;
    if (!img) return;
    plCanvas.width = img.width; plCanvas.height = img.height;
    plCanvas.getContext("2d").drawImage(img, 0, 0);
  }
  $("#plPrev", root).addEventListener("click", () => RSession.showPlot(RSession.plotIndex - 1));
  $("#plNext", root).addEventListener("click", () => RSession.showPlot(RSession.plotIndex + 1));
  $("#plClear", root).addEventListener("click", () => RSession.clearPlots());
  $("#plSave", root).addEventListener("click", () => plCanvas.toBlob(b => b && download(`plot-${RSession.plotIndex + 1}.png`, b), "image/png"));
  $("#plZoom", root).addEventListener("click", () => {
    if (plCanvas.hidden) return;
    const box = document.createElement("div");
    box.className = "r-zoom";
    box.innerHTML = `<img alt="" src="${plCanvas.toDataURL("image/png")}"><button class="btn" type="button">${t("r.close")}</button>`;
    const close = () => { box.remove(); removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    box.addEventListener("click", close); addEventListener("keydown", onKey);
    document.body.appendChild(box);
  });
  // identify() and locator(): click on the last plot; Finish (or Esc) ends, as in R
  let pickNote = "", pickNoteTimer = 0;
  function paintPick(){
    const p = RSession.pick, bar = $("#plPick", root);
    bar.hidden = !p;
    $("#plArea", root).classList.toggle("pl-picking", !!p);
    if (!p) return;
    const base = t(p.type === "locator" ? "r.pick.locator" : "r.pick.identify");
    $("#plPickMsg", root).textContent = pickNote || (p.count ? `${base} ${t("r.pick.count", { n: p.count })}` : p.nested ? `${base} ${t("r.pick.nested")}` : base);
  }
  function notePick(key){
    pickNote = key ? t(key) : ""; paintPick();
    clearTimeout(pickNoteTimer);
    if (key) pickNoteTimer = setTimeout(() => { pickNote = ""; paintPick(); }, 2500);
  }
  plCanvas.addEventListener("click", e => {
    if (!RSession.pick) return;
    if (RSession.plotIndex !== RSession.plots.length - 1){ RSession.showPlot(RSession.plots.length - 1); notePick("r.pick.last"); return; }
    const r = plCanvas.getBoundingClientRect();
    RSession.pickClick((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
      .then(res => notePick(res === "far" ? "r.pick.far" : res === "again" ? "r.pick.again" : ""));
  });
  $("#plPickDone", root).addEventListener("click", () => RSession.finishPick());
  const onPickKey = e => {
    if (e.key !== "Escape" || !RSession.pick || document.querySelector(".r-dialog-back, .r-menu, .r-zoom")) return;
    RSession.finishPick();
  };
  document.addEventListener("keydown", onPickKey);
  // new plots are drawn to fit the Plots tab (measured from the side pane, so it works while the tab is hidden)
  const side = $(".rw-side", root);
  const plotRO = new ResizeObserver(() => {
    const r = side.getBoundingClientRect(), bars = $(".rw-tabs", root).offsetHeight + 42;
    if (r.width > 50) RSession.setPlotSize(r.width - 18, r.height - bars - 18);
  });
  plotRO.observe(side);

  /* ---------- Help ---------- */
  const helpBody = $("#helpBody", root);
  function paintHelp(){
    const h = ui.help;
    $("#helpBack", root).disabled = !ui.helpBack.length;
    if (!h){ helpBody.innerHTML = `<p class="rw-empty">${t("r.helpEmpty")}</p>`; return; }
    if (h.text != null){ helpBody.innerHTML = `<pre class="help-text">${esc(h.text.replace(/_\x08/g, ""))}</pre>`; return; }
    const doc = new DOMParser().parseFromString(h.html, "text/html");
    doc.querySelectorAll("script, link, style, meta, title").forEach(n => n.remove());
    helpBody.innerHTML = `<div class="help-html">${doc.body.innerHTML}</div>`;
    helpBody.scrollTop = 0;
  }
  helpBody.addEventListener("click", e => {
    const a = e.target.closest("a"); if (!a) return;
    const href = a.getAttribute("href") || "";
    const m = href.match(/(?:\.\.\/\.\.\/([\w.]+)\/(?:html|help)\/|^)([^/#?]+)\.html(?:#.*)?$/);
    e.preventDefault();
    if (m) RSession.help(decodeURIComponent(m[2]), m[1] || (ui.help && ui.help.pkg));
    else if (/^https?:/.test(href)) window.open(href, "_blank", "noopener");
  });
  $("#helpForm", root).addEventListener("submit", e => {
    e.preventDefault();
    const q = $("#helpQ", root).value.trim();
    if (q) RSession.help(q);
  });
  $("#helpBack", root).addEventListener("click", () => {
    if (!ui.helpBack.length) return;
    ui.help = ui.helpBack.pop(); paintHelp();
  });

  /* ---------- Data (View): pages of 500 rows, sorted by a column if its name is clicked ---------- */
  const PAGE = 500;
  const fmtInt = n => n.toLocaleString(t("htmlLang"));
  let viewToken = 0;
  async function loadView(){
    const v = ui.view; if (!v) return;
    const token = ++viewToken;
    const page = await RSession.viewPage(v.id, v.from, PAGE, v.sort, v.desc);
    if (token !== viewToken) return;
    v.page = page || false; paintView();
  }
  function paintView(){
    const v = ui.view, bar = $("#dataBar", root), body = $("#dataBody", root);
    bar.hidden = !v;
    if (!v){ body.innerHTML = `<p class="rw-empty">${t("r.dataEmpty")}</p>`; return; }
    $("#dataHead", root).textContent = t("r.dv.title", { name: v.title, n: fmtInt(v.total), k: fmtInt(v.ncol) });
    const last = Math.max(1, v.total - PAGE + 1), to = Math.min(v.total, v.from + PAGE - 1);
    $("#dvRows", root).textContent = v.total ? t("r.dv.rows", { a: fmtInt(v.from), b: fmtInt(to), n: fmtInt(v.total) }) : "";
    $("#dvFirst", root).disabled = $("#dvPrev", root).disabled = v.from <= 1;
    $("#dvNext", root).disabled = $("#dvLast", root).disabled = to >= v.total;
    if (v.page === false){ body.innerHTML = `<p class="rw-empty">${t("r.dv.gone")}</p>`; return; }
    if (!v.page){ body.innerHTML = `<p class="rw-empty">${t("r.dv.loading")}</p>`; return; }
    const cols = v.page.columns.slice(1);
    const head = cols.map((c, i) => {
      const k = i + 1, on = v.sort === k;
      return `<th aria-sort="${on ? (v.desc ? "descending" : "ascending") : "none"}"><button type="button" class="fl-sort" data-vsort="${k}" title="${t("r.dv.sort")}">${esc(c)}${on ? (v.desc ? " ▼" : " ▲") : ""}</button></th>`;
    }).join("");
    body.innerHTML = `<table class="r-table data-table"><thead><tr><th></th>${head}</tr></thead><tbody>${
      v.page.rows.map(r => `<tr><th>${esc(r[0])}</th>${r.slice(1).map(c => `<td>${c === "NA" ? '<span class="na">NA</span>' : esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }
  const goRows = from => { const v = ui.view; if (!v) return; v.from = clamp(from, 1, Math.max(1, v.total - PAGE + 1)); $("#dataBody", root).scrollTop = 0; loadView(); };
  $("#dvFirst", root).addEventListener("click", () => goRows(1));
  $("#dvPrev", root).addEventListener("click", () => goRows(ui.view.from - PAGE));
  $("#dvNext", root).addEventListener("click", () => goRows(ui.view.from + PAGE));
  $("#dvLast", root).addEventListener("click", () => goRows(ui.view.total - PAGE + 1));
  $("#dataBody", root).addEventListener("click", e => {
    const b = e.target.closest("[data-vsort]"); if (!b || !ui.view) return;
    const k = +b.dataset.vsort, v = ui.view;
    // ascending, then descending, then the original order
    if (v.sort !== k){ v.sort = k; v.desc = false; } else if (!v.desc) v.desc = true; else { v.sort = 0; v.desc = false; }
    goRows(1);
  });

  /* ---------- Packages ---------- */
  function paintPkgs(){
    const q = ($("#pkQ", root).value || "").trim().toLowerCase(), list = RSession.pkgs.filter(p => !q || (p.name + " " + p.title).toLowerCase().includes(q));
    const group = (where, label) => {
      const rows = list.filter(p => p.where === where);
      if (!rows.length) return "";
      return `<tbody><tr class="pk-group"><th colspan="4">${label}</th></tr>${rows.map(p => `
        <tr><td class="fl-check"><input type="checkbox" data-load="${esc(p.name)}" aria-label="${t("r.pk.load", { name: esc(p.name) })}"${p.loaded ? " checked" : ""}${p.name === "base" ? " disabled" : ""}></td>
        <td class="pk-name"><button class="link-btn fl-name" type="button" data-pkhelp="${esc(p.name)}" title="${t("r.pk.helpTitle")}">${esc(p.name)}</button><span class="pk-title">${esc(p.title)}</span></td>
        <td class="f-size">${esc(p.version)}</td>
        <td class="pk-del">${where === "user" ? `<button class="icon-btn" type="button" data-pkdel="${esc(p.name)}" aria-label="${t("r.pk.remove", { name: esc(p.name) })}" title="${t("r.pk.remove", { name: esc(p.name) })}">×</button>` : ""}</td></tr>`).join("")}</tbody>`;
    };
    $("#pkBody", root).innerHTML = RSession.state !== "ready" ? "" : `<table class="r-table files-table pk-table">
      <thead><tr><th class="fl-check"></th><th>${t("r.name")}</th><th class="fl-h-size">${t("r.pk.version")}</th><th></th></tr></thead>
      ${group("user", t("r.pk.user"))}${group("app", t("r.pk.app"))}${group("base", t("r.pk.base"))}</table>
      ${RSession.pkgs.some(p => p.where === "user") || q ? "" : `<p class="rw-empty">${t("r.pk.none")}</p>`}`;
    ["pkInstall", "pkFile"].forEach(id => { $("#" + id, root).disabled = RSession.state !== "ready"; });
  }
  $("#pkQ", root).addEventListener("input", paintPkgs);
  $("#pkBody", root).addEventListener("change", e => {
    const n = e.target.dataset.load; if (!n) return;
    RSession.run(e.target.checked ? `library(${n})` : `detach("package:${n}", unload = TRUE)`);
  });
  $("#pkBody", root).addEventListener("click", async e => {
    const h = e.target.closest("[data-pkhelp]");
    if (h){ RSession.run(`help(package = "${h.dataset.pkhelp}")`); return; }
    const d = e.target.closest("[data-pkdel]");
    if (d){
      const name = d.dataset.pkdel;
      const r = await rDialog({ title: t("r.pk.removeTitle", { name }), message: esc(t("r.pk.removeMsg")),
        buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.pk.removeBtn"), primary: true, danger: true }] });
      if (r && r.button === "ok") RSession.run(`remove.packages("${name}", lib = .libPaths()[1])`);
    }
  });
  $("#pkInstall", root).addEventListener("click", async () => {
    const r = await rDialog({ title: t("r.pk.installTitle"), message: esc(t("r.pk.installMsg")), value: "",
      validate: async v => v.split(/[\s,;]+/).filter(Boolean).every(x => /^[A-Za-z][A-Za-z0-9.]*$/.test(x)) && v ? "" : t("r.pk.badNames") });
    if (!r || r.button !== "ok") return;
    const names = r.value.split(/[\s,;]+/).filter(Boolean);
    RSession.run(`install.packages(${names.length === 1 ? JSON.stringify(names[0]) : `c(${names.map(n => JSON.stringify(n)).join(", ")})`})`);
  });
  $("#pkFile", root).addEventListener("click", () => $("#pkIn", root).click());
  $("#pkIn", root).addEventListener("change", async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    const err = await RSession.installFile(new Uint8Array(await f.arrayBuffer()));
    if (err) rAlert(t("r.fl.errorTitle"), err);
    else rAlert(t("r.pk.installedTitle"), t("r.pk.installedMsg"));
  });

  /* ---------- Files ---------- */
  const fmtSize = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  const fmtDate = ms => { try { return new Intl.DateTimeFormat(t("htmlLang"), { dateStyle: "short", timeStyle: "short" }).format(new Date(ms)); } catch (e){ return ""; } };
  const ICON_DIR = `<svg class="fl-icon dir" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4A1.5 1.5 0 0 1 3 2.5h3l1.5 1.5H13A1.5 1.5 0 0 1 14.5 5.5v6.5A1.5 1.5 0 0 1 13 13.5H3A1.5 1.5 0 0 1 1.5 12z"/></svg>`;
  const ICON_FILE = `<svg class="fl-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.5h5L12.5 5v8.5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z M9 1.5V5h3.5"/></svg>`;
  const TEXT_EXT = /\.(r|rmd|qmd|txt|csv|tsv|md|json|log|html?|css|js|sh|ya?ml|xml|tex|rd|sql|py)$/i;
  const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
  if (!ui.sel) Object.assign(ui, { sel: new Set(), sort: { key: "name", dir: 1 } });
  const fullPath = name => RSession.join(RSession.dir, name);
  const selected = () => RSession.files.filter(f => ui.sel.has(f.name));

  function paintFiles(){
    $("#conCwd", root).textContent = tilde(RSession.cwd);
    const dir = RSession.dir, home = RSession.home;
    // where we are: Home › folder › folder (or the full path outside the home folder)
    const crumbs = [];
    if (dir === home || dir.startsWith(home + "/")){
      crumbs.push([home, t("r.fl.home")]);
      let p = home; for (const seg of dir.slice(home.length).split("/").filter(Boolean)){ p += "/" + seg; crumbs.push([p, seg]); }
    } else {
      crumbs.push(["/", "/"]);
      let p = ""; for (const seg of dir.split("/").filter(Boolean)){ p += "/" + seg; crumbs.push([p, seg]); }
    }
    $("#flPath", root).innerHTML = crumbs.map(([p, label], i) => i === crumbs.length - 1
      ? `<span class="fl-crumb" aria-current="location">${esc(label)}</span>`
      : `<button class="fl-crumb link-btn" type="button" data-go="${esc(p)}">${esc(label)}</button><span class="fl-sep" aria-hidden="true">›</span>`).join("")
      + (RSession.cwd === dir ? `<span class="fl-wd" title="${t("r.fl.isWd")}">${t("r.fl.wd")}</span>` : "");

    for (const n of [...ui.sel]) if (!RSession.files.some(f => f.name === n)) ui.sel.delete(n);
    const { key, dir: order } = ui.sort;
    const files = [...RSession.files].sort((a, b) => (b.dir - a.dir) || order * (key === "name" ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : (a[key] - b[key]) || a.name.localeCompare(b.name)));
    const head = (k, label) => `<th class="fl-h-${k}" aria-sort="${key === k ? (order > 0 ? "ascending" : "descending") : "none"}"><button type="button" class="fl-sort" data-sort="${k}">${label}${key === k ? (order > 0 ? " ▲" : " ▼") : ""}</button></th>`;
    const up = dir !== "/" && dir !== home ? `<tr class="fl-up"><td></td><td colspan="3"><button class="fl-name link-btn" type="button" data-go="${esc(RSession.dirName(dir))}">${ICON_DIR}..</button></td></tr>` : "";
    const all = files.length && files.every(f => ui.sel.has(f.name));
    $("#filesBody", root).innerHTML = `<table class="r-table files-table">
      <thead><tr><th class="fl-check"><input type="checkbox" id="flAll" aria-label="${t("r.fl.selectAll")}"${all ? " checked" : ""}${files.length ? "" : " disabled"}></th>${head("name", t("r.name"))}${head("size", t("r.fl.size"))}${head("mtime", t("r.fl.modified"))}</tr></thead>
      <tbody>${up}${files.map(f => `
        <tr${ui.sel.has(f.name) ? ' class="sel"' : ""}>
          <td class="fl-check"><input type="checkbox" data-sel="${esc(f.name)}" aria-label="${t("r.fl.select", { name: esc(f.name) })}"${ui.sel.has(f.name) ? " checked" : ""}></td>
          <td class="f-name"><button class="fl-name link-btn" type="button" data-${f.dir ? "go" : "open"}="${esc(f.name)}">${f.dir ? ICON_DIR : ICON_FILE}${esc(f.name)}</button>${/\.(csv|tsv|xlsx|xls)$/i.test(f.name) ? ` <button class="link-btn fl-import" type="button" data-import="${esc(f.name)}">${t("r.fl.import")}</button>` : ""}</td>
          <td class="f-size">${f.dir ? "" : fmtSize(f.size)}</td>
          <td class="f-date">${fmtDate(f.mtime)}</td>
        </tr>`).join("")}</tbody></table>
      ${files.length ? "" : `<p class="rw-empty">${t("r.noFiles")}</p>`}`;
    const n = ui.sel.size;
    $("#flDelete", root).disabled = !n; $("#flRename", root).disabled = n !== 1;
    $("#flFoot", root).textContent = RSession.state !== "ready" ? "" : RSession.persistent ? t("r.fl.kept") : t("r.fl.notKept");
    ["flNewDir", "flNewFile", "flUpload", "flMore", "flRefresh"].forEach(id => { $("#" + id, root).disabled = RSession.state !== "ready"; });
  }

  /* After a rename, move or delete, open script tabs follow their files. */
  function filesMoved(from, to){
    for (const x of RTabs.list){
      if (!x.path) continue;
      if (x.path === from || x.path.startsWith(from + "/")){
        if (to) x.path = to + x.path.slice(from.length);
        else { x.name = RSession.baseName(x.path); x.path = null; x.saved = ""; }
      }
    }
    RTabs.save(); paintTabs();
  }
  const fail = err => err ? rAlert(t("r.fl.errorTitle"), err) : null;

  async function newFolder(){
    const r = await rDialog({ title: t("r.fl.newFolder"), value: "", validate: async v => badName(v) || (await RSession.exists(resolvePath(v)) ? t("r.fl.exists") : "") });
    if (r && r.button === "ok") fail(await RSession.mkdir(resolvePath(r.value)));
  }
  async function newFile(kind){
    const r = await rDialog({ title: kind === "r" ? t("r.fl.newR") : t("r.fl.newText"), value: kind === "r" ? "script.R" : "notes.txt",
      validate: async v => badName(v) || (await RSession.exists(resolvePath(v)) ? t("r.fl.exists") : "") });
    if (!r || r.button !== "ok") return;
    const path = resolvePath(r.value), err = await RSession.writeFile(path, new Uint8Array(0));
    if (err) return fail(err);
    openFile(path);
  }
  async function renameSel(){
    const [f] = selected(); if (!f) return;
    const from = fullPath(f.name);
    const r = await rDialog({ title: t("r.fl.renameTitle", { name: f.name }), value: f.name,
      validate: async v => badName(v) || (v.includes("/") ? t("r.fl.badName") : v !== f.name && await RSession.exists(fullPath(v)) ? t("r.fl.exists") : "") });
    if (!r || r.button !== "ok" || r.value === f.name) return;
    const to = fullPath(r.value), err = await RSession.rename(from, to);
    if (err) return fail(err);
    ui.sel.clear(); ui.sel.add(r.value); filesMoved(from, to); paintFiles();
  }
  async function copySel(){
    const [f] = selected(); if (!f) return;
    const dot = f.dir ? -1 : f.name.lastIndexOf(".");
    const suggestion = dot > 0 ? `${f.name.slice(0, dot)} - ${t("r.fl.copySuffix")}${f.name.slice(dot)}` : `${f.name} - ${t("r.fl.copySuffix")}`;
    const r = await rDialog({ title: t("r.fl.copyTitle", { name: f.name }), message: esc(t("r.fl.pathHint")), value: suggestion,
      validate: async v => badName(v) || (await RSession.exists(resolvePath(v)) ? t("r.fl.exists") : "") });
    if (r && r.button === "ok") fail(await RSession.copy(fullPath(f.name), resolvePath(r.value)));
  }
  async function moveSel(){
    const list = selected(); if (!list.length) return;
    const r = await rDialog({ title: t("r.fl.moveTitle", { n: list.length }), message: esc(t("r.fl.moveHint")), value: tilde(RSession.dir) + "/",
      validate: async v => badName(v) || (!(await RSession.isDir(resolvePath(v))) ? t("r.fl.notFolder") : "") });
    if (!r || r.button !== "ok") return;
    const to = resolvePath(r.value);
    if (to === RSession.dir) return;
    const err = await RSession.move(list.map(f => fullPath(f.name)), to);
    for (const f of list) if (!(await RSession.exists(fullPath(f.name)))) filesMoved(fullPath(f.name), RSession.join(to, f.name));
    ui.sel.clear(); paintFiles(); fail(err);
  }
  async function deleteSel(){
    const list = selected(); if (!list.length) return;
    const names = list.map(f => `<li>${f.dir ? ICON_DIR : ICON_FILE}${esc(f.name)}</li>`).join("");
    const r = await rDialog({ title: t("r.fl.deleteTitle", { n: list.length }), message: `<ul class="r-dialog-list">${names}</ul><p>${esc(t("r.fl.deleteWarn"))}</p>`,
      buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.delete"), primary: true, danger: true }] });
    if (!r || r.button !== "ok") return;
    const err = await RSession.remove(list.map(f => fullPath(f.name)));
    list.forEach(f => filesMoved(fullPath(f.name), null));
    ui.sel.clear(); paintFiles(); fail(err);
  }
  /* Download: one file as it is; a folder or several files as a .zip. */
  async function downloadSel(){
    const list = selected(); if (!list.length) return;
    if (list.length === 1 && !list[0].dir){
      const bytes = await RSession.readFile(fullPath(list[0].name)); if (bytes) download(list[0].name, new Blob([bytes]));
      return;
    }
    const entries = [];
    for (const f of list){
      if (!f.dir){ entries.push({ name: f.name, bytes: await RSession.readFile(fullPath(f.name)), mtime: new Date(f.mtime) }); continue; }
      for (const rel of await RSession.tree(fullPath(f.name))) entries.push({ name: f.name + "/" + rel, bytes: await RSession.readFile(RSession.join(fullPath(f.name), rel)) });
    }
    download((list.length === 1 ? list[0].name : RSession.baseName(RSession.dir) || "files") + ".zip", makeZip(entries));
  }
  async function upload(fileList){
    if (needR() || !fileList.length) return;
    const clash = [];
    for (const f of fileList) if (RSession.files.some(x => x.name === f.name)) clash.push(f.name);
    if (clash.length){
      const r = await rDialog({ title: t("r.fl.replaceTitle"), message: `<ul class="r-dialog-list">${clash.map(n => `<li>${esc(n)}</li>`).join("")}</ul><p>${esc(t("r.fl.replaceMany"))}</p>`,
        buttons: [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.fl.replaceBtn"), primary: true, danger: true }] });
      if (!r || r.button !== "ok") return;
    }
    for (const f of fileList){
      const err = await RSession.writeFile(fullPath(f.name), new Uint8Array(await f.arrayBuffer()));
      if (err) return fail(err);
      const open = RTabs.list.find(x => x.path === fullPath(f.name));       // an open script was replaced: reload it if unchanged
      if (open && !RTabs.dirty(open)){ const text = await f.text(); Object.assign(open, { text, saved: text }); editorFor(open).value = text; }
    }
    RTabs.save(); paintTabs();
  }
  function previewImage(name, bytes){
    const type = /\.svg$/i.test(name) ? "image/svg+xml" : "image/" + name.split(".").pop().toLowerCase().replace("jpg", "jpeg");
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const box = document.createElement("div");
    box.className = "r-zoom";
    box.innerHTML = `<img alt="${esc(name)}" src="${url}"><button class="btn" type="button">${t("r.close")}</button>`;
    const close = () => { box.remove(); URL.revokeObjectURL(url); removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    box.addEventListener("click", close); addEventListener("keydown", onKey);
    document.body.appendChild(box);
  }
  const rName = n => /^[A-Za-z.][A-Za-z0-9._]*$/.test(n) && !/^\.\d/.test(n) ? n : "data";
  /* Import: read a CSV, TSV or Excel file into an object named after it and show it in Data
     (an Excel file with several sheets asks which one). */
  async function importFile(name, anchor){
    const v = rName(name.replace(/\.(csv|tsv|xlsx|xls)$/i, "").replace(/[^A-Za-z0-9._]/g, "_"));
    const path = JSON.stringify(tilde(fullPath(name)));
    if (!/\.xlsx?$/i.test(name)){
      RSession.run(`${v} <- ${/\.tsv$/i.test(name) ? "read.delim" : "read.csv"}(${path})\nView(${v})`);
      return;
    }
    let sheet = "";
    if (/\.xlsx$/i.test(name)){
      const sheets = await RSession.strings(`tryCatch(readxl::excel_sheets(${path}), error = function(e) character())`);
      if (sheets.length > 1){
        const pick = await rMenu(anchor, sheets.map((s, i) => ({ id: String(i), label: s })));
        if (pick == null) return;
        sheet = `, sheet = ${JSON.stringify(sheets[+pick])}`;
      }
    }
    RSession.run(`library(readxl)\n${v} <- read_excel(${path}${sheet})\nView(${v})`);
  }

  $("#filesBody", root).addEventListener("click", async e => {
    const sortBtn = e.target.closest("[data-sort]");
    if (sortBtn){ const k = sortBtn.dataset.sort; ui.sort = { key: k, dir: ui.sort.key === k ? -ui.sort.dir : 1 }; paintFiles(); return; }
    const go = e.target.closest("[data-go]");
    if (go){ const d = go.dataset.go; ui.sel.clear(); await RSession.setDir(d.startsWith("/") ? d : fullPath(d)); return; }
    const imp = e.target.closest("[data-import]");
    if (imp){ importFile(imp.dataset.import, imp); return; }
    const open = e.target.closest("[data-open]");
    if (open){
      const name = open.dataset.open, path = fullPath(name), f = RSession.files.find(x => x.name === name);
      if (IMAGE_EXT.test(name)){ const bytes = await RSession.readFile(path); if (bytes) previewImage(name, bytes); }
      else if (/\.xlsx?$/i.test(name)) importFile(name, open);
      else if (TEXT_EXT.test(name) || (f && f.size < 2e6 && !/\.(rds|rdata|rda|zip|gz|xlsx?|pdf)$/i.test(name))) openFile(path);
      else { const bytes = await RSession.readFile(path); if (bytes) download(name, new Blob([bytes])); }
    }
  });
  $("#filesBody", root).addEventListener("change", e => {
    if (e.target.id === "flAll"){ ui.sel = new Set(e.target.checked ? RSession.files.map(f => f.name) : []); paintFiles(); return; }
    const n = e.target.dataset.sel; if (n == null) return;
    e.target.checked ? ui.sel.add(n) : ui.sel.delete(n);
    paintFiles();
  });
  $("#flPath", root).addEventListener("click", e => { const go = e.target.closest("[data-go]"); if (go){ ui.sel.clear(); RSession.setDir(go.dataset.go); } });
  $("#flNewDir", root).addEventListener("click", newFolder);
  $("#flNewFile", root).addEventListener("click", async e => {
    const id = await rMenu(e.currentTarget, [{ id: "r", label: t("r.fl.newR") }, { id: "txt", label: t("r.fl.newText") }]);
    if (id) newFile(id);
  });
  $("#flUpload", root).addEventListener("click", () => $("#fileIn", root).click());
  $("#fileIn", root).addEventListener("change", async e => { const list = [...e.target.files]; e.target.value = ""; await upload(list); });
  $("#flDelete", root).addEventListener("click", deleteSel);
  $("#flRename", root).addEventListener("click", renameSel);
  $("#flRefresh", root).addEventListener("click", () => RSession.refreshFiles());
  $("#flMore", root).addEventListener("click", async e => {
    const n = ui.sel.size;
    const id = await rMenu(e.currentTarget, [
      { id: "copy", label: t("r.fl.copy"), disabled: n !== 1 },
      { id: "move", label: t("r.fl.move"), disabled: !n },
      { id: "download", label: t("r.fl.download"), disabled: !n },
      "-",
      { id: "setwd", label: t("r.fl.setWd"), disabled: RSession.cwd === RSession.dir },
      { id: "gowd", label: t("r.fl.goWd"), disabled: RSession.cwd === RSession.dir },
      { id: "home", label: t("r.fl.goHome"), disabled: RSession.dir === RSession.home },
    ]);
    if (id === "copy") copySel();
    else if (id === "move") moveSel();
    else if (id === "download") downloadSel();
    else if (id === "setwd") RSession.run(`setwd(${JSON.stringify(tilde(RSession.dir))})`);
    else if (id === "gowd"){ ui.sel.clear(); RSession.setDir(RSession.cwd); }
    else if (id === "home"){ ui.sel.clear(); RSession.setDir(RSession.home); }
  });
  // drop files from the computer onto the Files tab to upload them
  const flPanel = $('[data-panel="files"]', root);
  flPanel.addEventListener("dragover", e => { if ([...e.dataTransfer.types].includes("Files")){ e.preventDefault(); flPanel.classList.add("fl-drop"); } });
  flPanel.addEventListener("dragleave", e => { if (!flPanel.contains(e.relatedTarget)) flPanel.classList.remove("fl-drop"); });
  flPanel.addEventListener("drop", e => { e.preventDefault(); flPanel.classList.remove("fl-drop"); upload([...e.dataTransfer.files]); });

  /* ---------- restart ---------- */
  $("#rStop", root).addEventListener("click", () => RSession.stop());
  const restartBtn = $("#rRestart", root);
  restartBtn.addEventListener("click", () => {
    if (!restartBtn.dataset.armed){
      restartBtn.dataset.armed = "1"; restartBtn.textContent = t("r.restartConfirm");
      setTimeout(() => { if (restartBtn.isConnected){ delete restartBtn.dataset.armed; restartBtn.textContent = t("r.restart"); } }, 3000);
      return;
    }
    delete restartBtn.dataset.armed; restartBtn.textContent = t("r.restart");
    RSession.restart();
  });
  root.addEventListener("click", e => { if (e.target.id === "rRetry") RSession.start(); });

  /* ---------- session events ---------- */
  const off = RSession.on((type, data) => {
    if (type === "out"){ const stick = nearBottom(); conOut.appendChild(lineEl(data)); if (conOut.childElementCount > 4000) conOut.firstChild.remove(); if (stick || data.kind === "echo") conOut.scrollTop = conOut.scrollHeight; }
    else if (type === "state" || type === "prompt"){ paintStatus(); if (type === "state"){ paintFiles(); paintTabs(); paintPkgs(); if (RSession.state === "ready") runInbox(); } }
    else if (type === "plot"){ if (data && data.fresh) showTab("plots"); else if (ui.tab === "plots") paintPlot(); }
    else if (type === "env") paintEnv();
    else if (type === "files") paintFiles();
    else if (type === "help"){ if (ui.help) ui.helpBack.push(ui.help); if (ui.helpBack.length > 30) ui.helpBack.shift(); ui.help = data; paintHelp(); showTab("help"); }
    else if (type === "view"){ ui.view = { ...data, from: 1, sort: 0, desc: false, page: null }; paintView(); showTab("data"); loadView(); }
    else if (type === "pkgs") paintPkgs();
    else if (type === "pick"){
      if (data && !data.count){ showTab("plots"); RSession.showPlot(RSession.plots.length - 1); }
      pickNote = ""; paintPick(); paintStatus();
    }
  });

  // options(width) follows the console's width
  const conRO = new ResizeObserver(() => {
    const w = conOut.clientWidth; if (w < 50) return;
    RSession.setWidth((w - 16) / charBox(conIn).w);
  });
  conRO.observe(conOut);

  function runInbox(){
    if (rInbox == null || RSession.state === "none") return;
    const code = rInbox; rInbox = null;
    RSession.run(code);
    conIn.focus();
  }
  PAGES.r.runInbox = runInbox;

  paintTabs(); paintConsole(); paintStatus(); paintPick(); paintEnv(); paintHelp(); paintView(); paintFiles(); paintPkgs(); showTab(ui.tab);
  RSession.start().then(ok => { if (ok) runInbox(); });
  if (!rInbox) conIn.focus({ preventScroll: true });

  return () => { off(); plotRO.disconnect(); conRO.disconnect(); Completion.close(); document.removeEventListener("keydown", onSaveKey); document.removeEventListener("keydown", onPickKey); clearTimeout(pickNoteTimer); };
};
