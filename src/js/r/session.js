"use strict";
/* ============================================================
   R session: real R (webR, R compiled to WebAssembly) running in a
   background worker, with no internet.

   The built page carries the webR files in one block
   (<script type="application/octet-stream" id="r-pack">, added by
   build.js). Starting R:
     1. unpack the block (base64 → gunzip → files);
     2. start webR. webR expects to download its files from a web
        address (BASE below). Nothing is downloaded: the page answers
        webR's request for its worker script, and the files are handed
        to the worker, which answers R's own requests from memory
        (WORKER_PRELUDE);
     3. run R's real console loop: lines are sent one at a time when R
        shows its prompt ("> " or "+ "), exactly like a terminal.

   One session lives for the whole visit: leaving the R page and coming
   back keeps the workspace, the console, the plots and the history.

   Listeners get (type, data):
     "state"   — RSession.state changed
     "out"     — { kind: "stdout" | "stderr" | "echo" | "info", text, prompt? }
     "prompt"  — R is waiting at RSession.prompt
     "plot"    — the plots changed (RSession.plots: [{ image: <canvas> }], RSession.plotIndex)
     "help"    — { title, html } or { title, text }
     "view"    — { title, total, columns, rows } from View(x)
     "pick"    — identify() or locator() is waiting for clicks on the last plot (RSession.pick), or null when done
     "env"     — RSession.env changed
     "files"   — the Files tab changed (RSession.files, RSession.dir, RSession.cwd)

   Files: the home folder (/home/web_user) is kept in the browser's storage
   (IndexedDB, through webR's IDBFS), so files and folders survive Restart R
   and reloading the app. RSession.persistent says whether that worked; if the
   browser refuses storage, files live only as long as the session.
   ============================================================ */
const RSession = (() => {
  const BASE = "https://r.probest.invalid/";       // never contacted: every request is answered locally
  const MAX_LINES = 4000;                           // console lines kept

  let webR = null, starting = null, packBuf = null;
  const S = {
    state: "off",              // off | starting | ready | failed | closed | none (this file has no R)
    error: "",
    prompt: "> ",
    waiting: false,            // R is at a prompt, waiting for a line
    queue: [],                 // lines waiting to be sent to R
    cmd: { lines: [], out: [] },   // the command R is running: its lines (since the "> " prompt) and what it printed
    pick: null,                // identify()/locator() waiting for clicks on the plot: { type, nested, on, count }
    again: null,               // that command is being run again with the clicks (see "clicks on the plot")
    held: 0,                   // helpers running in R between two console lines
    transcript: [],            // console output kept between page visits
    history: [],               // lines typed in the console
    plots: [],                 // [{ image: <canvas> }], one per plot page
    plotIndex: -1,
    env: [],                   // [{ name, cls, desc, value, frame }]
    files: [],                 // the folder shown in the Files tab: [{ name, dir, size, mtime }]
    dir: "",                   // that folder ("" until R has started: the home folder)
    cwd: "/home/web_user",     // R's working directory
    home: "/home/web_user",
    persistent: false,         // the home folder is kept in the browser's storage
    pkgs: [],                  // installed packages: [{ name, version, title, where: user|app|base, loaded }]
    plotSize: [0, 0],
    width: 0,
    versions: {},
  };
  const subs = new Set();
  const emit = (type, data) => { for (const f of subs) { try { f(type, data); } catch (e) { console.error(e); } } };
  const setState = (st, error = "") => { S.state = st; S.error = error; emit("state"); };
  const out = (kind, text, prompt) => {
    const line = { kind, text, prompt };
    S.transcript.push(line);
    if (S.transcript.length > MAX_LINES) S.transcript.splice(0, S.transcript.length - MAX_LINES);
    emit("out", line);
  };

  const PKG_SRC = "/probest/src", PKG_LIB = "/probest/library";
  async function mkdirs(dir){
    let p = "";
    for (const seg of dir.split("/").filter(Boolean)){
      p += "/" + seg;
      try { await webR.FS.mkdir(p); } catch (e){ /* already there */ }
    }
  }
  const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);
  /* Can this page keep data in IndexedDB? (Some browsers refuse it, e.g. in private windows.) */
  const storageWorks = () => new Promise(resolve => {
    try {
      const req = indexedDB.open("probest-check");
      req.onsuccess = () => { req.result.close(); resolve(true); };
      req.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 3000);
    } catch (e){ resolve(false); }
  });
  const packEl = () => document.getElementById("r-pack");
  const available = () => !!packEl() && typeof DecompressionStream === "function";

  /* ---------- unpacking ---------- */
  async function unpack(){
    if (packBuf) return packBuf;
    const gz = new Blob([base64Bytes(packEl().textContent.trim())]);
    packBuf = await new Response(gz.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    return packBuf;
  }
  /* Base64 → bytes, in slices (a 32 MB data: address is too long for some browsers). */
  function base64Bytes(b64){
    if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(b64);
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    const out = new Uint8Array(b64.length / 4 * 3 - pad);
    let o = 0;
    for (let i = 0; i < b64.length; i += 1 << 20){
      const part = atob(b64.slice(i, i + (1 << 20)));
      for (let j = 0; j < part.length; j++) out[o++] = part.charCodeAt(j);
    }
    return out;
  }
  function readPack(buf){
    const headLen = new DataView(buf).getUint32(0, true);
    const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headLen)));
    const start = 4 + headLen, files = {}, texts = {}, rpkgs = {};
    for (const [name, off, len] of index){
      if (name === "webr.js" || name === "webr-worker.js") texts[name] = new TextDecoder().decode(new Uint8Array(buf, start + off, len));
      else if (name.startsWith("probest/R/")) rpkgs[name.slice(10)] = new Uint8Array(buf.slice(start + off, start + off + len));
      else files[name] = buf.slice(start + off, start + off + len);         // a copy, handed over to the worker
    }
    return { files, texts, rpkgs };
  }

  /* Runs in the worker before webR's own code. The page sends the files in the first
     message; requests for BASE/<file> are then answered from them. Blob addresses must be
     made inside the worker: a page opened from disk can't share its own with the worker.
     Parts of R's file system left out of the app (manuals, translations, map data; see
     vendor/webr/README.md) are answered with an empty folder instead of an error. */
  const WORKER_PRELUDE = `(function(){
const B=${JSON.stringify(BASE)},M={};
const type=f=>f.endsWith(".wasm")?"application/wasm":f.endsWith(".js")?"text/javascript":"application/octet-stream";
const blob=(x,t)=>URL.createObjectURL(new Blob([x],{type:t||"application/octet-stream"}));
self.addEventListener("message",e=>{const d=e.data;if(d&&d.probestFiles){e.stopImmediatePropagation();
for(const k in d.probestFiles)M[k]=blob(d.probestFiles[k],type(k));}});
const EMPTY_IMAGE=blob('{"files":[],"gzip":false}',"application/json"),EMPTY=blob(new Uint8Array(0));
const map=u=>{u=String(u);if(u.startsWith(B)){const k=u.slice(B.length).split(/[?#]/)[0];if(M[k])return M[k];
if(k.endsWith(".js.metadata"))return EMPTY_IMAGE;if(k.endsWith(".data"))return EMPTY;
console.warn("R asked for a file that is not in this app: "+k);}return u;};
const f=self.fetch;self.fetch=(i,o)=>f(typeof i==="string"||i instanceof URL?map(i):i,o);
const open=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u,...r){const v=map(u);if(v!==String(u)&&String(m).toUpperCase()==="HEAD")m="GET";return open.call(this,m,v,...r);};
const imp=self.importScripts;self.importScripts=(...u)=>imp(...u.map(map));
})();
`;

  function loadScript(text){
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
      s.onload = resolve; s.onerror = () => reject(new Error("webR could not be loaded"));
      document.head.appendChild(s);
    });
  }

  /* ---------- starting ---------- */
  /* The R block sits after the app's script, so wait until the page has been read. */
  const pageRead = () => document.readyState !== "loading" ? Promise.resolve()
    : new Promise(r => document.addEventListener("DOMContentLoaded", r, { once: true }));

  function start(){
    if (S.state === "ready") return Promise.resolve(true);
    if (starting) return starting;
    starting = (async () => {
      setState("starting");
      await pageRead();
      if (!available()){ starting = null; setState("none"); return false; }
      try {
        const el = packEl();
        S.versions = { r: el.dataset.r, webr: el.dataset.webr };
        const { files, texts, rpkgs } = readPack(await unpack());
        if (typeof WebRLib === "undefined") await loadScript(texts["webr.js"]);
        const workerUrl = URL.createObjectURL(new Blob([WORKER_PRELUDE + texts["webr-worker.js"]], { type: "text/javascript" }));

        // webR asks for BASE/webr-worker.js with XMLHttpRequest, then starts a Worker from it.
        const xhrOpen = XMLHttpRequest.prototype.open, PageWorker = window.Worker;
        XMLHttpRequest.prototype.open = function(m, u, ...r){ if (String(u) === BASE + "webr-worker.js") u = workerUrl; return xhrOpen.call(this, m, u, ...r); };
        window.Worker = function(url, opts){
          const w = new PageWorker(url, opts);
          w.postMessage({ probestFiles: files }, Object.values(files));
          return w;
        };
        try {
          webR = new WebRLib.WebR({ baseUrl: BASE, channelType: WebRLib.ChannelType.PostMessage });
          await webR.init();
        } finally {
          window.Worker = PageWorker; XMLHttpRequest.prototype.open = xhrOpen;
        }
        await webR.evalRVoid(SETUP_R);
        // keep the home folder in the browser's storage (IndexedDB), if the browser allows it.
        // Loading must finish before anything is saved back, or the saved files would be replaced.
        S.persistent = false;
        try {
          if (!(await storageWorks())) throw new Error("IndexedDB is not available");
          await webR.FS.mount("IDBFS", {}, S.home);
          await withTimeout(webR.FS.syncfs(true), 10000);
          await webR.evalRVoid(`setwd("${S.home}")`);
          S.persistent = true;
        } catch (e){ console.warn("Files are not kept in this browser: " + (e && e.message)); }
        // the app's own packages (src/R: readxl, car) are installed for this session; packages the
        // user installs go to ~/.probest/library, kept with the other files
        for (const [rel, bytes] of Object.entries(rpkgs)){
          const path = PKG_SRC + "/" + rel;
          await mkdirs(path.slice(0, path.lastIndexOf("/")));
          await webR.FS.writeFile(path, bytes);
        }
        await webR.evalRVoid(`get(".setup_library", envir = as.environment("probest:tools"))(${rString(PKG_SRC)}, ${rString(PKG_LIB)}, ${rString(S.home + "/.probest/library")})`);
        // sizes measured while R was starting
        if (S.plotSize[0]) await webR.evalRVoid(`assign(".size", c(${S.plotSize[0]}, ${S.plotSize[1]}), envir = as.environment("probest:tools"))`);
        if (S.width) await webR.evalRVoid(`options(width = ${S.width})`);
        S.waiting = false; S.queue.length = 0; S.again = null; S.pick = null; S.held = 0; S.cmd = { lines: [], out: [] };
        readLoop(webR);
        setState("ready");
        return true;
      } catch (e){
        console.error(e);
        webR = null;
        setState("failed", e && e.message || String(e));
        return false;
      } finally {
        starting = null;
      }
    })();
    return starting;
  }

  /* R code run once at start: helpers kept out of the workspace, in an attached
     environment "probest:tools" (it also masks View() and prints help as HTML). */
  const SETUP_R = String.raw`
local({
  tools_env <- attach(NULL, name = "probest:tools")
  assign(".size", c(640, 480), envir = tools_env)
  options(device = function(...) webr::canvas(width = get(".size", envir = as.environment("probest:tools"))[1],
                                              height = get(".size", envir = as.environment("probest:tools"))[2], bg = "white"),
          help_type = "text", menu.graphics = FALSE)
  webr::pager_install()

  # help pages as HTML: written to a file and shown with file.show(), which the app receives
  links <- new.env()          # links to other help pages, per package
  help_print <- function(x, ...) {
    paths <- as.character(x)
    if (!length(paths)) {
      cat(gettextf("No documentation for %s in specified packages and libraries:", sQuote(attr(x, "topic"))), "\n",
          gettextf("you could try %s", sQuote(paste0("??", attr(x, "topic")))), "\n", sep = "")
      return(invisible(x))
    }
    p <- paths[1]
    pkg <- basename(dirname(dirname(p)))
    if (is.null(links[[pkg]])) links[[pkg]] <- tools::findHTMLlinks(dirname(dirname(p)), level = 0:1)
    f <- tempfile(fileext = ".html")
    tools::Rd2HTML(utils:::.getHelpFile(p), out = f, package = pkg, Links = links[[pkg]], stylesheet = "", dynamic = FALSE)
    writeLines(c(paste0("<!--probest:help ", pkg, "-->"), readLines(f, warn = FALSE)), f)
    file.show(f, title = attr(x, "topic"), delete.file = TRUE)
    if (length(paths) > 1)
      cat(gettextf("Help on topic %s was found in several packages; showing %s.", sQuote(attr(x, "topic")), pkg), "\n")
    invisible(x)
  }
  registerS3method("print", "help_files_with_topic", help_print, envir = asNamespace("utils"))

  # View(x): the Data tab asks for one page of rows at a time (sorted by a column, if asked),
  # so data sets of any size can be browsed. The last few viewed tables are kept.
  views <- new.env(); view_ids <- character()
  assign("View", function(x, title) {
    if (missing(title)) title <- paste(deparse(substitute(x))[1], collapse = "")
    if (!is.data.frame(x)) x <- as.data.frame(x)
    id <- paste0("v", length(view_ids) + 1)
    assign(id, x, envir = views); view_ids <<- c(view_ids, id)
    if (length(view_ids) > 5) { rm(list = view_ids[1], envir = views); view_ids <<- view_ids[-1] }
    f <- tempfile(fileext = ".txt")
    writeLines(paste0("%%probest:view%%", id, "%%", nrow(x), "%%", ncol(x), "%%", title), f)
    file.show(f, title = title, delete.file = TRUE)
    invisible(NULL)
  }, envir = tools_env)
  assign(".view_page", function(id, from, n, sort = 0L, desc = FALSE) {
    x <- get(id, envir = views)
    o <- if (sort > 0) order(x[[sort]], decreasing = desc, na.last = TRUE) else seq_len(nrow(x))
    idx <- o[seq.int(from, length.out = max(0, min(n, nrow(x) - from + 1)))]
    page <- x[idx, , drop = FALSE]
    cols <- lapply(page, function(v) {
      if (is.list(v)) vapply(v, function(e) paste(utils::capture.output(utils::str(e, give.head = FALSE))[1], collapse = ""), "")
      else if (is.numeric(v) && !is.integer(v)) ifelse(is.na(v), "NA", format(v, digits = 7, trim = TRUE, drop0trailing = TRUE))
      else ifelse(is.na(v), "NA", as.character(v))
    })
    rn <- if (.row_names_info(x) < 0) as.character(idx) else rownames(x)[idx]
    out <- data.frame(rn, cols, check.names = FALSE, stringsAsFactors = FALSE)
    names(out) <- c("", names(x))
    con <- textConnection("csv", "w", local = TRUE)
    utils::write.table(out, con, sep = ",", qmethod = "double", row.names = FALSE)
    close(con)
    paste(csv, collapse = "\n")
  }, envir = tools_env)

  # the Environment tab: name, class, short description, value
  assign(".env", function() {
    e <- globalenv()
    unlist(lapply(ls(e), function(k) {
      x <- get(k, envir = e)
      d <- if (is.data.frame(x)) sprintf("%d obs. of %d variables", nrow(x), ncol(x))
        else if (is.function(x)) ""
        else if (is.matrix(x)) sprintf("%d x %d matrix", nrow(x), ncol(x))
        else if (is.list(x)) sprintf("List of %d", length(x))
        else if (is.factor(x)) sprintf("Factor w/ %d levels", nlevels(x))
        else if (is.atomic(x) && length(x) != 1) sprintf("%s [%d]", class(x)[1], length(x))
        else if (is.atomic(x)) ""
        else class(x)[1]
      v <- if (is.function(x)) sub("\\s*NULL$", "", paste(trimws(deparse(args(x))), collapse = " "))
        else if (is.atomic(x) && length(x) == 1 && !is.factor(x)) paste(format(x), collapse = "")
        else if (is.factor(x)) paste(paste0('"', utils::head(levels(x), 6), '"'), collapse = ", ")
        else if (is.list(x) && !is.data.frame(x)) ""
        else tryCatch(paste(utils::capture.output(utils::str(x, give.attr = FALSE, give.head = FALSE, vec.len = 3, max.level = 0, nchar.max = 60)), collapse = " "), error = function(e) "")
      c(k, class(x)[1], d, substr(trimws(v), 1, 160), if (is.data.frame(x) || is.matrix(x)) "1" else "0")
    }))
  }, envir = tools_env)

  # the Files tab: a folder's contents (name, folder?, size, modified), after the folder itself,
  # the working directory and the home folder
  assign(".ls", function(dir) {
    dir <- normalizePath(dir, mustWork = TRUE)
    if (!dir.exists(dir)) stop("not a folder: ", dir)
    f <- setdiff(list.files(dir, all.files = FALSE, include.dirs = TRUE), "default.profraw")
    i <- file.info(file.path(dir, f))
    c(dir, getwd(), normalizePath("~"),
      as.vector(rbind(f, ifelse(i$isdir, "1", "0"), format(i$size, scientific = FALSE, trim = TRUE),
                      format(floor(as.numeric(i$mtime)), scientific = FALSE, trim = TRUE))))
  }, envir = tools_env)
  # a file operation: "" when it worked, the reason when it didn't
  assign(".try", function(expr) tryCatch({ force(expr); "" },
    error = function(e) conditionMessage(e), warning = function(w) conditionMessage(w)), envir = tools_env)

  # ---------- packages ----------
  # Build an installed package from its source folder (DESCRIPTION, NAMESPACE, R/*.R), in this R:
  # the same steps as R CMD INSTALL for a package with only R code.
  build_pkg <- function(src, lib) {
    name <- read.dcf(file.path(src, "DESCRIPTION"), fields = "Package")[1, 1]
    dest <- file.path(lib, name)
    unlink(dest, recursive = TRUE)
    dir.create(file.path(dest, "R"), recursive = TRUE); dir.create(file.path(dest, "Meta"))
    desc <- read.dcf(file.path(src, "DESCRIPTION"))
    desc <- cbind(desc, Built = paste0("R ", getRversion(), "; ; ", format(Sys.time(), tz = "UTC", usetz = TRUE), "; unix"))
    write.dcf(desc, file.path(dest, "DESCRIPTION"))
    file.copy(file.path(src, "NAMESPACE"), dest)
    code <- unlist(lapply(sort(list.files(file.path(src, "R"), pattern = "[.][Rr]$", full.names = TRUE)), readLines, warn = FALSE))
    writeLines(code, file.path(dest, "R", name))
    saveRDS(tools:::.split_description(tools:::.read_description(file.path(dest, "DESCRIPTION"))), file.path(dest, "Meta", "package.rds"))
    saveRDS(parseNamespaceFile(name, lib, mustExist = FALSE), file.path(dest, "Meta", "nsInfo.rds"))
    tools:::code2LazyLoadDB(name, lib.loc = lib)
    file.copy(file.path(R.home("share"), "R", "nspackloader.R"), file.path(dest, "R", name), overwrite = TRUE)
    invisible(name)
  }
  assign(".setup_library", function(src, lib, user) {
    dir.create(lib, recursive = TRUE, showWarnings = FALSE)
    for (d in list.dirs(src, recursive = FALSE)) try(build_pkg(d, lib))
    dir.create(user, recursive = TRUE, showWarnings = FALSE)
    .libPaths(c(user, lib, .libPaths()))
    assign(".libs", c(user = user, app = lib), envir = as.environment("probest:tools"))
  }, envir = tools_env)

  # install.packages() downloads webR builds of CRAN packages (needs the internet) into ~/.probest/library,
  # where they are kept with the other files. The app's own readxl and car don't count as installed,
  # so the real ones can be installed over them.
  assign("install.packages", function(pkgs, lib = NULL, repos = getOption("webr_pkg_repos"), ...) {
    if (missing(pkgs) || !length(pkgs)) stop("name the packages, e.g. install.packages('ggplot2')", call. = FALSE)
    libs <- get(".libs", envir = as.environment("probest:tools"))
    if (is.null(lib)) lib <- libs[["user"]]
    old <- .libPaths(); on.exit(.libPaths(old))
    .libPaths(setdiff(old, libs[["app"]]))
    for (p in pkgs) {
      if (length(find.package(p, lib.loc = setdiff(old, libs[["app"]]), quiet = TRUE))) { message(p, " is already installed"); next }
      message("Installing ", p, " (and what it needs) from ", repos, " …")
      problems <- character()
      err <- tryCatch(withCallingHandlers(webr::install(p, repos = repos, lib = lib, mount = FALSE),
          warning = function(w) { problems <<- c(problems, conditionMessage(w)); invokeRestart("muffleWarning") }),
        error = function(e) conditionMessage(e))
      if (length(find.package(p, lib.loc = lib, quiet = TRUE))) {
        message(p, " installed. Load it with library(", p, ").")
      } else {
        why <- c(if (is.character(err)) err, problems)
        message("Could not install ", p, if (length(why)) paste0(": ", why[length(why)]))
        if (any(grepl("download|cannot open|internet|URL", why, ignore.case = TRUE)))
          message("Installing packages needs an internet connection; once installed they work offline.")
      }
    }
    invisible(NULL)
  }, envir = tools_env)
  # a webR binary package (.tgz) from a file, for when there is no internet
  assign(".install_file", function(path) {
    lib <- get(".libs", envir = as.environment("probest:tools"))[["user"]]
    files <- utils::untar(path, list = TRUE, tar = "internal")
    name <- sub("/.*$", "", files[1])
    if (!any(files == paste0(name, "/DESCRIPTION")) || !any(startsWith(files, paste0(name, "/Meta/"))))
      stop("this isn't an installed (binary) R package for webR", call. = FALSE)
    unlink(file.path(lib, name), recursive = TRUE)
    utils::untar(path, exdir = lib, tar = "internal")
    name
  }, envir = tools_env)
  # the Packages tab: name, version, title, where it comes from, whether it is loaded
  assign(".pkgs", function() {
    libs <- get(".libs", envir = as.environment("probest:tools"))
    ip <- installed.packages(fields = "Title", noCache = TRUE)
    ip <- ip[!duplicated(ip[, "Package"]), , drop = FALSE]
    where <- ifelse(ip[, "LibPath"] == libs[["user"]], "user", ifelse(ip[, "LibPath"] == libs[["app"]], "app", "base"))
    loaded <- paste0("package:", ip[, "Package"]) %in% search()
    title <- gsub("\\s+", " ", ip[, "Title"]); title[is.na(title)] <- ""
    as.vector(rbind(ip[, "Package"], ip[, "Version"], title, where, ifelse(loaded, "1", "0")))
  }, envir = tools_env)

  # ---------- Stop: the workspace is saved after every command, to be put back after a stop ----------
  assign(".snapshot", function(dir) {
    e <- globalenv(); nm <- ls(e, all.names = TRUE)
    size <- sum(vapply(nm, function(n) as.numeric(utils::object.size(get(n, envir = e))), 0))
    dir.create(dir, recursive = TRUE, showWarnings = FALSE)
    if (size > 200e6) { unlink(file.path(dir, "session.RData")); return("") }
    save(list = nm, envir = e, file = file.path(dir, "session.RData"), compress = FALSE)
    attached <- sub("^package:", "", grep("^package:", search(), value = TRUE))
    saveRDS(list(wd = getwd(), packages = rev(attached)), file.path(dir, "session-info.rds"))
    ""
  }, envir = tools_env)
  assign(".restore", function(dir) {
    f <- file.path(dir, "session.RData")
    if (!file.exists(f)) return("none")
    load(f, envir = globalenv())
    info <- tryCatch(readRDS(file.path(dir, "session-info.rds")), error = function(e) NULL)
    if (!is.null(info)) {
      try(setwd(info$wd), silent = TRUE)
      now <- sub("^package:", "", grep("^package:", search(), value = TRUE))
      for (p in setdiff(info$packages, now)) try(suppressPackageStartupMessages(library(p, character.only = TRUE)), silent = TRUE)
    }
    "ok"
  }, envir = tools_env)

  # readline() and menu() would have to stop R and wait, which a page opened from a file can't do
  assign("readline", function(prompt = "") stop("readline() can't wait for typed input in this app: ",
    "put the value in the script instead, e.g. n <- 10", call. = FALSE), envir = tools_env)
  assign("menu", function(choices, graphics = FALSE, title = NULL) stop("menu() can't wait for a choice in this app: ",
    "put the choice in the script instead, e.g. option <- 2", call. = FALSE), envir = tools_env)

  # identify() and locator(). R can't stop here and wait for clicks on the plot (a page opened from a
  # file has no way to block R), so they work in rounds:
  #   1. the call notes what it needs, tells the app (a message, as View() does) and ends the command;
  #   2. the app lets you click on the plot; each click goes to .pick_click, which does what R does
  #      (nearest point within the tolerance, label on the side you clicked);
  #   3. on Finish the app runs the command again from its start. The random number generator is put
  #      back as it was at that start, so the command repeats itself exactly, and this time the call
  #      returns the points chosen. A command with several such calls takes one round per call.
  # The versions here replace the ones in the graphics package itself, so code in packages and
  # methods built on locator() (identify() for dendrograms, for one) get them too.
  pick <- new.env()
  pick$job <- NULL; pick$done <- list(); pick$answers <- list(); pick$page <- 0L
  setHook("before.plot.new", function() pick$page <- pick$page + 1L)
  setHook("before.grid.newpage", function() pick$page <- pick$page + 1L)
  # the random number generator's state when a command starts: noted when the one before it ends
  pick_mark <- function(...) { pick$seed <- list(get0(".Random.seed", globalenv(), inherits = FALSE)); TRUE }
  pick_mark()
  addTaskCallback(pick_mark, name = "probest:pick")
  options(error = function() pick_mark())
  pick_answer <- function() {
    if (!length(pick$answers)) return(NULL)
    a <- pick$answers[[1L]]; pick$answers <- pick$answers[-1L]
    # the command drew the plot again: put the labels back on it
    if (a$page != pick$page) for (d in a$draws) do.call(d[[1L]], d[-1L])
    a
  }
  pick_start <- function(job) {
    if (grDevices::dev.cur() == 1L) stop("plot.new has not been called yet", call. = FALSE)
    job$page <- pick$page; job$draws <- list()
    pick$job <- job
    f <- tempfile(); writeLines("", f)
    file.show(f, title = paste0("probest:pick:", job$type, if (job$nested) ":nested"), delete.file = TRUE)
    invokeRestart("abort")
  }
  identify_default <- function(x, y = NULL, labels = seq_along(x), pos = FALSE, n = length(x), plot = TRUE,
                               atpen = FALSE, offset = 0.5, tolerance = 0.25, order = FALSE, ...) {
    a <- pick_answer(); if (!is.null(a)) return(a$value)
    xy <- grDevices::xy.coords(x, y, setLab = FALSE)
    if (n <= 0 || !length(xy$x)) return(integer())
    pick_start(list(type = "identify", nested = sys.nframe() > 2L, x = xy$x, y = xy$y,
                    labels = rep_len(as.character(labels), length(xy$x)),
                    pos = pos, n = min(n, length(xy$x)), plot = plot, atpen = atpen, offset = offset,
                    tolerance = tolerance, order = order, dots = list(...), chosen = integer(), where = integer()))
  }
  locator <- function(n = 512, type = "n", ...) {
    a <- pick_answer(); if (!is.null(a)) return(a$value)
    if (n <= 0) return(NULL)
    pick_start(list(type = "locator", nested = sys.nframe() > 1L, n = n, ltype = type, dots = list(...),
                    px = numeric(), py = numeric()))
  }
  # put a function in the graphics package, and in the copies other loaded packages took of it
  replace_in_graphics <- function(name, f) {
    put <- function(env) if (exists(name, envir = env, inherits = FALSE)) {
      unlockBinding(name, env); assign(name, f, envir = env); lockBinding(name, env)
    }
    put(asNamespace("graphics")); put(as.environment("package:graphics"))
    for (ns in setdiff(loadedNamespaces(), c("base", "graphics"))) put(parent.env(asNamespace(ns)))
  }
  replace_in_graphics("locator", locator)
  replace_in_graphics("identify.default", identify_default)
  registerS3method("identify", "default", identify_default, envir = asNamespace("graphics"))
  # a click at (fx, fy), as fractions of the plot image from its top left corner
  assign(".pick_click", function(fx, fy) {
    j <- pick$job
    if (is.null(j)) return("none")
    add <- function(f, ...) {
      args <- c(list(...), j$dots)
      do.call(f, args)
      j$draws[[length(j$draws) + 1L]] <<- c(list(f), args)
    }
    grconvertX <- graphics::grconvertX; grconvertY <- graphics::grconvertY
    ux <- grconvertX(fx, "ndc", "user"); uy <- grconvertY(1 - fy, "ndc", "user")
    if (j$type == "locator") {
      if (j$ltype %in% c("l", "o") && length(j$px)) add(graphics::lines, c(j$px[length(j$px)], ux), c(j$py[length(j$py)], uy))
      if (j$ltype %in% c("p", "o")) add(graphics::points, ux, uy)
      j$px <- c(j$px, ux); j$py <- c(j$py, uy)
      pick$job <- j
      return(if (length(j$px) >= j$n) "done" else "ok")
    }
    cx <- grconvertX(fx, "ndc", "inches"); cy <- grconvertY(1 - fy, "ndc", "inches")
    px <- grconvertX(j$x, "user", "inches"); py <- grconvertY(j$y, "user", "inches")
    d <- sqrt((px - cx)^2 + (py - cy)^2); d[!is.finite(d)] <- Inf
    k <- which.min(d)
    if (!length(k) || d[k] > j$tolerance) return("far")
    if (k %in% j$chosen) return("again")
    dx <- cx - px[k]; dy <- cy - py[k]
    p <- if (abs(dx) >= abs(dy)) (if (dx >= 0) 4L else 2L) else (if (dy >= 0) 3L else 1L)
    if (j$plot) {
      if (j$atpen) add(graphics::text, ux, uy, j$labels[k])
      else add(graphics::text, j$x[k], j$y[k], j$labels[k], pos = p, offset = j$offset)
    }
    j$chosen <- c(j$chosen, k); j$where <- c(j$where, p)
    pick$job <- j
    if (length(j$chosen) >= j$n) "done" else "ok"
  }, envir = tools_env)
  # no more clicks: keep what the call will return when the command runs again
  assign(".pick_finish", function() {
    j <- pick$job
    if (is.null(j)) return(invisible())
    value <- if (j$type == "locator") {
      if (length(j$px)) list(x = j$px, y = j$py) else NULL
    } else {
      ind <- sort(j$chosen)
      if (j$pos || j$order) {
        v <- list(ind = ind)
        if (j$pos) v$pos <- j$where[match(ind, j$chosen)]
        if (j$order) v$order <- match(ind, j$chosen)
        v
      } else ind
    }
    pick$done[[length(pick$done) + 1L]] <- list(value = value, page = j$page, draws = j$draws)
    pick$job <- NULL
    invisible()
  }, envir = tools_env)
  # before the command runs again: its identify() and locator() calls return the answers, in order,
  # and the random numbers start where they started the first time
  assign(".pick_arm", function() {
    pick$answers <- pick$done
    seed <- pick$seed[[1L]]
    if (is.null(seed)) suppressWarnings(rm(".Random.seed", envir = globalenv()))
    else assign(".Random.seed", seed, envir = globalenv())
    invisible()
  }, envir = tools_env)
  # the command is over (or was stopped)
  assign(".pick_reset", function() {
    pick$job <- NULL; pick$done <- list(); pick$answers <- list(); pick_mark()
    invisible()
  }, envir = tools_env)

  # q() would end R for good in this page: point to Restart R instead
  quit_here <- function(...) cat("To start a new, empty session use the Restart R button; q() isn't available here.\n")
  assign("q", quit_here, envir = tools_env); assign("quit", quit_here, envir = tools_env)

  # Tab completion, with R's own completion engine (as in the R terminal)
  assign(".complete", function(line) {
    utils:::.assignLinebuffer(line); utils:::.assignEnd(nchar(line))
    token <- utils:::.guessTokenFromLine(); utils:::.completeToken()
    c(token, head(utils:::.retrieveCompletions(), 200))
  }, envir = tools_env)
})
invisible(NULL)
`;

  /* ---------- the console loop ---------- */
  async function readLoop(w){
    for (;;){
      let m;
      try { m = await w.read(); } catch (e){ break; }
      if (w !== webR) break;                                  // restarted: this loop belongs to the old session
      switch (m.type){
        case "stdout": show("stdout", String(m.data)); break;
        case "stderr": show("stderr", String(m.data)); break;
        case "prompt":
          S.prompt = String(m.data); S.waiting = true;
          if (S.pick){
            // identify() or locator() ended the command to wait for clicks: the code after it waits too
            if (!S.pick.on){ S.pick.on = true; emit("pick", S.pick); }
            emit("prompt");
            break;
          }
          if (S.again && S.prompt === "> "){
            // the command that was run again is over
            S.again = null;
            await tool("pick_reset");
            if (w !== webR) break;
          }
          emit("prompt");
          if (S.queue.length || (S.again && S.again.lines.length)) pump(); else if (S.prompt === "> ") afterRun();
          break;
        case "canvas": canvasMessage(m.data); break;
        case "pager": {
          const mark = String(m.data.title || "").match(/^probest:pick:(identify|locator)(:nested)?$/);
          if (!mark){ pagerMessage(m.data); break; }
          S.pick = { type: mark[1], nested: !!mark[2], on: false, count: 0 };
          if (m.data.deleteFile) webR.FS.unlink(m.data.path).catch(() => {});
          break;
        }
        case "closed":
          webR = null; S.waiting = false; S.queue.length = 0; S.again = null; endPick();
          out("info", "R session ended.");
          setState("closed");
          return;
      }
    }
  }
  /* What R prints. While a command runs again (after clicks on a plot), the lines it already printed
     the first time are not shown twice: a line is left out only if it is the same as the one printed
     at that point the first time, so nothing new is ever hidden. */
  function show(kind, text){
    const cmd = S.cmd, again = S.again;
    if (again && again.seen < cmd.out.length){
      const o = cmd.out[again.seen];
      if (o.kind === kind && o.text === text){ again.seen++; return; }
      again.seen = Infinity;                                   // it went another way: show everything from here
    }
    if (cmd.out.length < 5000) cmd.out.push({ kind, text }); else if (again) again.seen = Infinity;
    out(kind, text);
  }
  function pump(){
    if (!S.waiting || !webR || S.pick || S.held) return;
    let line;
    if (S.again && S.again.lines.length) line = S.again.lines.shift();        // sent again, not typed again: no echo
    else if (S.queue.length){
      line = S.queue.shift();
      if (S.prompt === "> ") S.cmd = { lines: [], out: [] };
      S.cmd.lines.push(line);
      out("echo", line, S.prompt);
    } else return;
    S.waiting = false;
    emit("prompt");
    webR.writeConsole(line);
  }

  /* Send code to R as if typed in the console (several lines are sent one by one). */
  function run(code, { history = false } = {}){
    if (S.state === "none") return;
    const lines = String(code).replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
    if (history && code.trim()){
      S.history = S.history.filter(h => h !== code.replace(/\n+$/, "")).concat(code.replace(/\n+$/, ""));
      if (S.history.length > 500) S.history.shift();
    }
    S.queue.push(...lines);
    if (S.state !== "ready") start(); else pump();
    emit("prompt");
  }
  const busy = () => S.state === "starting" || (S.state === "ready" && (!S.waiting || S.queue.length > 0 || !!S.pick));

  /* ---------- identify() and locator(): clicks on the plot ----------
     See the R side (SETUP_R) for how the rounds work. Here:
       S.pick   — a call is waiting for clicks; nothing is sent to R's console meanwhile
       S.again  — the command is being run again: { lines: still to send, seen: printed lines matched so far }
       S.held   — a helper is running in R between two console lines; pump() waits for it */
  const NO_PLOT_CAPTURE = { captureGraphics: false };       // draw on R's own device, the plot on screen
  async function tool(name, args = ""){
    if (!webR) return "";
    const w = webR;
    S.held++;
    try { return await w.evalRString(`paste(get(".${name}", envir = as.environment("probest:tools"))(${args}), collapse = "")`, NO_PLOT_CAPTURE); }
    catch (e){ console.warn(e); return ""; }
    finally { S.held--; }
  }
  let clicks = Promise.resolve();
  /* A click at (fx, fy), as fractions of the plot image from its top left corner.
     Resolves to "ok", "far" (no point near), "again" (already labelled), "done" or "none". */
  function pickClick(fx, fy){
    const click = async () => {
      const p = S.pick;
      if (!p || !p.on) return "none";
      const res = await tool("pick_click", `${+fx}, ${+fy}`) || "none";
      if (S.pick !== p) return "none";
      if (res === "ok" || res === "done"){ p.count++; emit("pick", p); }
      if (res === "done") await finishPick();
      return res;
    };
    return (clicks = clicks.then(click, click));
  }
  /* No more clicks (Finish, Esc, or the n points were chosen): run the command again with the answer. */
  async function finishPick(){
    const p = S.pick;
    if (!p || !p.on) return;
    p.on = false;
    await tool("pick_finish"); await tool("pick_arm");
    if (S.pick !== p) return;                                // stopped or restarted meanwhile
    S.again = { lines: S.cmd.lines.slice(), seen: 0 };
    endPick();
    pump(); emit("prompt");
  }
  function endPick(){
    if (!S.pick) return;
    S.pick = null; emit("pick", null);
  }

  /* ---------- while R is idle ---------- */
  let refreshing = false, refreshAgain = false;
  async function afterRun(){
    if (refreshing){ refreshAgain = true; return; }
    refreshing = true;
    try {
      do {
        refreshAgain = false;
        await snapshot(); await sync();
        await Promise.all([refreshEnv(), refreshFiles(), refreshPkgs()]);
      } while (refreshAgain);
    } finally { refreshing = false; }
  }
  async function strings(code){
    if (!webR) return [];
    try { return await webR.evalRRaw(code, "string[]"); } catch (e){ return []; }
  }
  async function refreshEnv(){
    const v = await strings(`get(".env", envir = as.environment("probest:tools"))()`);
    const env = [];
    for (let i = 0; i + 4 < v.length; i += 5) env.push({ name: v[i], cls: v[i + 1], desc: v[i + 2], value: v[i + 3], frame: v[i + 4] === "1" });
    S.env = env; emit("env");
  }
  /* List the folder shown in the Files tab (or another one, which then becomes the shown one).
     A folder that no longer exists falls back to the home folder. */
  async function refreshFiles(dir = S.dir || S.home){
    let v = await strings(`get(".ls", envir = as.environment("probest:tools"))(${rString(dir)})`);
    if (!v.length && dir !== S.home) v = await strings(`get(".ls", envir = as.environment("probest:tools"))(${rString(S.home)})`);
    if (!v.length) return false;
    [S.dir, S.cwd, S.home] = v;
    const files = [];
    for (let i = 3; i + 3 < v.length; i += 4) files.push({ name: v[i], dir: v[i + 1] === "1", size: +v[i + 2], mtime: +v[i + 3] * 1000 });
    S.files = files; emit("files");
    return true;
  }
  const rString = s => JSON.stringify(String(s));          // a JSON string is also a valid R string

  /* Completions for the text before the cursor: { token, list } or null. */
  async function complete(before){
    if (S.state !== "ready" || !S.waiting) return null;
    const v = await strings(`get(".complete", envir = as.environment("probest:tools"))(${rString(before)})`);
    if (!v.length) return null;
    return { token: v[0], list: v.slice(1) };
  }

  /* The size new plots are drawn at (CSS pixels; drawn at twice that for sharp screens). */
  function setPlotSize(w, h){
    w = Math.max(200, Math.round(w)); h = Math.max(160, Math.round(h));
    if (S.plotSize[0] === w && S.plotSize[1] === h) return;
    S.plotSize = [w, h];
    if (webR && S.state === "ready") webR.evalRVoid(`assign(".size", c(${w}, ${h}), envir = as.environment("probest:tools"))`).catch(() => {});
  }
  /* options(width) follows the console width, so printed output fits. */
  function setWidth(chars){
    chars = clamp(Math.floor(chars), 40, 200);
    if (S.width === chars) return;
    S.width = chars;
    if (webR && S.state === "ready") webR.evalRVoid(`options(width = ${chars})`).catch(() => {});
  }

  /* ---------- plots ---------- */
  /* R's canvas device sends each drawing step as an image to paint over the page so far. */
  function canvasMessage(d){
    if (d.event === "canvasNewPage"){
      S.plots.push({ image: null });
      if (S.plots.length > 60) S.plots.shift();
      S.plotIndex = S.plots.length - 1;
      emit("plot", { fresh: true });
    } else if (d.event === "canvasImage" && d.image){
      if (!S.plots.length){ S.plots.push({ image: null }); S.plotIndex = 0; }
      const p = S.plots[S.plots.length - 1];
      if (!p.image){ p.image = document.createElement("canvas"); p.image.width = d.image.width; p.image.height = d.image.height; }
      p.image.getContext("2d").drawImage(d.image, 0, 0);
      if (d.image.close) d.image.close();
      S.plotIndex = S.plots.length - 1;
      emit("plot", {});
    }
  }
  function showPlot(i){ if (i >= 0 && i < S.plots.length){ S.plotIndex = i; emit("plot", {}); } }
  function clearPlots(){ S.plots = []; S.plotIndex = -1; emit("plot", {}); }

  /* ---------- help, View(), and other text R wants to show ---------- */
  async function pagerMessage(d){
    let text = "";
    try { text = new TextDecoder().decode(await webR.FS.readFile(d.path)); } catch (e){ return; }
    if (d.deleteFile) webR.FS.unlink(d.path).catch(() => {});
    const title = String(d.title || "").replace(/^R Help on /, "");
    if (text.startsWith("<!--probest:help")) emit("help", { title, html: text, pkg: (text.match(/^<!--probest:help (\S+)-->/) || [])[1] });
    else if (text.startsWith("%%probest:view%%")){
      const [id, total, ncol, ...title] = text.trim().slice(16).split("%%");
      emit("view", { id, total: +total, ncol: +ncol, title: title.join("%%") });
    }
    else emit("help", { title, text });
  }
  /* One page of a viewed table: { columns, rows } (rows start with the row name), or null. */
  async function viewPage(id, from, n, sort = 0, desc = false){
    if (!webR || S.state !== "ready") return null;
    try {
      const csv = await webR.evalRString(`get(".view_page", envir = as.environment("probest:tools"))(${rString(id)}, ${from}, ${n}, ${sort}L, ${desc ? "TRUE" : "FALSE"})`);
      const rows = parseCSV(csv);
      return { columns: rows.shift() || [], rows };
    } catch (e){ return null; }
  }
  function parseCSV(s){
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < s.length; i++){
      const c = s[i];
      if (q){
        if (c === '"'){ if (s[i + 1] === '"'){ cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ","){ row.push(cell); cell = ""; }
      else if (c === "\n"){ row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (c !== "\r") cell += c;
    }
    if (cell || row.length){ row.push(cell); rows.push(row); }
    return rows;
  }
  /* Ask for a help page without echoing anything in the console (links in the Help tab). */
  function help(topic, pkg){
    if (!webR || S.state !== "ready") return;
    const code = `print(utils::help(${rString(topic)}${pkg ? `, package = ${rString(pkg)}` : ""}))`;
    webR.evalRVoid(code).catch(() => {});
  }
  function view(name){
    if (webR && S.state === "ready") webR.evalRVoid(`get("View", envir = as.environment("probest:tools"))(get(${rString(name)}, envir = globalenv()), ${rString(name)})`).catch(() => {});
  }

  /* ---------- Stop ----------
     A page opened from a file can't interrupt R (that needs cross-origin isolation, which only a web
     server can give). So after every command the workspace is saved (~/.probest/session.RData), and
     Stop ends R, starts it again with the same files, and loads that save: the objects, the working
     directory and the loaded packages are as they were before the command that was stopped. */
  const SNAP = "~/.probest";
  async function snapshot(){
    if (webR && S.state === "ready") await webR.evalRVoid(`get(".snapshot", envir = as.environment("probest:tools"))(${rString(SNAP)})`).catch(() => {});
  }
  async function stop(){
    if (!webR || !busy() || S.state !== "ready") return;
    if (S.pick && S.pick.on){
      // R is only waiting for clicks: forget them and the rest of the code, R keeps running
      endPick(); S.again = null; S.queue.length = 0;
      out("info", "Stopped.");
      emit("prompt");
      await tool("pick_reset");
      afterRun();
      return;
    }
    const old = webR; webR = null;
    try { old.close(); } catch (e){}
    S.waiting = false; S.queue.length = 0; S.again = null; endPick();
    out("info", "Stopped.");
    setState("off");
    if (!(await start())) return;
    let res = "";
    try { res = await webR.evalRString(`get(".restore", envir = as.environment("probest:tools"))(${rString(SNAP)})`); } catch (e){}
    out("info", res === "ok" ? "The workspace is back as it was before the stopped command."
      : "There was no saved workspace to put back (it is saved after each command, up to 200 MB).");
    afterRun();
  }

  /* ---------- packages ---------- */
  async function refreshPkgs(){
    const v = await strings(`get(".pkgs", envir = as.environment("probest:tools"))()`);
    const list = [];
    for (let i = 0; i + 4 < v.length; i += 5) list.push({ name: v[i], version: v[i + 1], title: v[i + 2], where: v[i + 3], loaded: v[i + 4] === "1" });
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    S.pkgs = list; emit("pkgs");
  }
  /* Install a downloaded webR package (.tgz). Returns "" or the reason it failed. */
  async function installFile(bytes){
    if (!webR || S.state !== "ready") return "R is not running";
    const tmp = "/tmp/probest-package.tgz";
    await webR.FS.writeFile(tmp, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    let msg;
    try { msg = await webR.evalRString(`get(".try", envir = as.environment("probest:tools"))(get(".install_file", envir = as.environment("probest:tools"))(${rString(tmp)}))`); }
    catch (e){ msg = e && e.message || String(e); }
    await sync(); await refreshPkgs();
    return msg;
  }

  /* ---------- files ----------
     Paths are absolute ("/home/web_user/data/a.csv"). Operations go through R, so they see the
     same file system as R code; each returns "" when it worked, or the reason it didn't. */
  const join = (dir, name) => dir.replace(/\/+$/, "") + "/" + name;
  const baseName = p => p.replace(/\/+$/, "").split("/").pop();
  const dirName = p => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
  /* Save the home folder to the browser's storage. One save at a time (webR warns about overlapping ones). */
  let syncing = Promise.resolve();
  function sync(){
    const w = webR;
    if (!w || !S.persistent) return syncing;
    return (syncing = syncing.then(() => withTimeout(w.FS.syncfs(false), 10000)).catch(e => console.warn("Saving files: " + (e && e.message))));
  }
  async function op(code){
    if (!webR || S.state !== "ready") return "R is not running";
    let msg;
    try { msg = await webR.evalRString(`get(".try", envir = as.environment("probest:tools"))(local({ ${code} }))`); }
    catch (e){ msg = e && e.message || String(e); }
    await sync(); await refreshFiles();
    return msg;
  }
  const exists = async path => (await strings(`as.character(file.exists(${rString(path)}))`))[0] === "TRUE";
  const isDir = async path => (await strings(`as.character(dir.exists(${rString(path)}))`))[0] === "TRUE";
  const mkdir = path => op(`if (file.exists(${rString(path)})) stop("already exists"); dir.create(${rString(path)}, recursive = TRUE)`);
  const rename = (from, to) => op(`if (file.exists(${rString(to)})) stop("already exists"); if (!file.rename(${rString(from)}, ${rString(to)})) stop("could not rename")`);
  /* Copy a file or a folder (with what is inside) to a new path. */
  const copy = (from, to) => op(`f <- ${rString(from)}; to <- ${rString(to)}
    if (file.exists(to)) stop("already exists")
    if (dir.exists(f)) { dir.create(to); ok <- all(file.copy(list.files(f, full.names = TRUE, all.files = TRUE, no.. = TRUE), to, recursive = TRUE, copy.date = TRUE)) }
    else ok <- file.copy(f, to, copy.date = TRUE)
    if (!ok) stop("could not copy")`);
  /* Move files and folders into another folder. */
  const move = (paths, toDir) => op(`to <- ${rString(toDir)}; if (!dir.exists(to)) stop("not a folder: ", to)
    for (f in c(${paths.map(rString).join(", ")})) {
      d <- file.path(to, basename(f))
      if (normalizePath(f) == normalizePath(to) || startsWith(normalizePath(to), paste0(normalizePath(f), "/"))) stop("can't move a folder into itself")
      if (file.exists(d)) stop(basename(f), ": already exists in ", to)
      if (!file.rename(f, d)) stop("could not move ", basename(f))
    }`);
  const remove = paths => op(`unlink(c(${paths.map(rString).join(", ")}), recursive = TRUE)`);
  async function writeFile(path, bytes){
    if (!webR) return "R is not running";
    try { await webR.FS.writeFile(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); }
    catch (e){ return e && e.message || "could not write"; }
    await sync(); await refreshFiles();
    return "";
  }
  async function readFile(path){ return webR ? webR.FS.readFile(path) : null; }
  /* Every file under a folder, as paths relative to it (for downloading a folder as a .zip). */
  const tree = dir => strings(`list.files(${rString(dir)}, recursive = TRUE, all.files = TRUE)`);
  function setDir(dir){ return refreshFiles(dir); }

  /* ---------- restart ---------- */
  async function restart(){
    if (starting) await starting;
    // save the files first; R may be stuck in a loop (that is often why it is restarted), so don't wait long
    await Promise.race([sync(), new Promise(r => setTimeout(r, 1500))]);
    const old = webR; webR = null;
    if (old){ try { old.close(); } catch (e){} }
    S.waiting = false; S.queue.length = 0; S.env = []; S.files = []; S.again = null; endPick();
    clearPlots(); emit("env"); emit("files");
    out("info", "Restarting R…");
    setState("off");
    return start();
  }

  return {
    get state(){ return S.state; }, get error(){ return S.error; },
    get prompt(){ return S.prompt; }, get waiting(){ return S.waiting; }, get queued(){ return S.queue.length; },
    get transcript(){ return S.transcript; }, get history(){ return S.history; },
    get plots(){ return S.plots; }, get plotIndex(){ return S.plotIndex; },
    get env(){ return S.env; }, get files(){ return S.files; }, get cwd(){ return S.cwd; },
    get dir(){ return S.dir || S.home; }, get home(){ return S.home; }, get persistent(){ return S.persistent; },
    get versions(){ return S.versions; },
    get pkgs(){ return S.pkgs; }, get pick(){ return S.pick; },
    strings,
    available, start, run, busy, restart, stop, complete, setPlotSize, setWidth, viewPage, refreshPkgs, installFile,
    showPlot, clearPlots, help, view, pickClick, finishPick,
    join, baseName, dirName, setDir, refreshFiles, exists, isDir, mkdir, rename, copy, move, remove, writeFile, readFile, tree,
    clearTranscript(){ S.transcript.length = 0; },
    on(f){ subs.add(f); return () => subs.delete(f); },
  };
})();
