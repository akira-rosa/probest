"use strict";
/* ============================================================
   Small pieces used by the R console's script tabs and Files tab:
   a dialog (question, name or path to type, confirmation), a pop-up
   menu, and a .zip maker for downloading folders and several files.
   ============================================================ */

/* A modal dialog. Resolves to the id of the button pressed (and the typed value), or null on Esc.
     rDialog({ title, message, value, buttons: [{ id, label, primary, danger }], validate(value) → "" | error })
   With `value` the dialog has a text field; Enter presses the primary button. */
function rDialog({ title, message = "", value = null, buttons, validate }){
  buttons = buttons || [{ id: "cancel", label: t("r.cancel") }, { id: "ok", label: t("r.ok"), primary: true }];
  return new Promise(resolve => {
    const back = document.createElement("div");
    back.className = "r-dialog-back";
    back.innerHTML = `<form class="r-dialog" role="dialog" aria-modal="true" aria-labelledby="rDlgTitle">
      <h2 id="rDlgTitle">${esc(title)}</h2>
      ${message ? `<div class="r-dialog-msg">${message}</div>` : ""}
      ${value != null ? `<input class="r-field" name="v" spellcheck="false" autocomplete="off" aria-labelledby="rDlgTitle">` : ""}
      <p class="r-dialog-err" role="alert" hidden></p>
      <div class="r-dialog-btns">${buttons.map(b => `<button class="btn${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}" type="${b.primary ? "submit" : "button"}" data-b="${b.id}">${esc(b.label)}</button>`).join("")}</div>
    </form>`;
    const form = back.firstElementChild, input = form.elements.v, err = $(".r-dialog-err", form);
    const before = document.activeElement;
    if (input) input.value = value;
    const done = res => { back.remove(); removeEventListener("keydown", onKey, true); if (before && before.focus) before.focus(); resolve(res); };
    const press = async id => {
      const v = input ? input.value.trim() : undefined;
      const primary = buttons.find(b => b.id === id && b.primary);
      if (primary && validate){
        const msg = await validate(v);
        if (msg){ err.textContent = msg; err.hidden = false; if (input) input.focus(); return; }
      }
      done({ button: id, value: v });
    };
    const onKey = e => { if (e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); done(null); } };
    form.addEventListener("submit", e => { e.preventDefault(); const p = buttons.find(b => b.primary); if (p) press(p.id); });
    form.addEventListener("click", e => { const b = e.target.closest("[data-b]"); if (b && b.type !== "submit"){ e.preventDefault(); press(b.dataset.b); } });
    back.addEventListener("mousedown", e => { if (e.target === back) done(null); });
    addEventListener("keydown", onKey, true);
    document.body.appendChild(back);
    if (input){ input.focus(); const dot = value.lastIndexOf("."), slash = value.lastIndexOf("/") + 1; input.setSelectionRange(slash, dot > slash ? dot : value.length); }
    else (form.querySelector(".btn.primary") || form.querySelector(".btn")).focus();
  });
}
const rAlert = (title, message) => rDialog({ title, message: esc(message), buttons: [{ id: "ok", label: t("r.ok"), primary: true }] });

/* A pop-up menu under a button. items: [{ id, label, disabled }] or "-" for a line. Resolves to the id, or null. */
function rMenu(anchor, items){
  return new Promise(resolve => {
    const menu = document.createElement("div");
    menu.className = "r-menu"; menu.setAttribute("role", "menu");
    menu.innerHTML = items.map(i => i === "-" ? `<hr>` :
      `<button type="button" role="menuitem" data-id="${i.id}"${i.disabled ? " disabled" : ""}>${esc(i.label)}</button>`).join("");
    const r = anchor.getBoundingClientRect();
    document.body.appendChild(menu);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(4, Math.min(r.left, innerWidth - w - 4)) + "px";
    menu.style.top = (r.bottom + 4 + h < innerHeight ? r.bottom + 4 : Math.max(4, r.top - h - 4)) + "px";
    const close = id => { menu.remove(); removeEventListener("mousedown", outside, true); removeEventListener("keydown", onKey, true); anchor.focus(); resolve(id); };
    const outside = e => { if (!menu.contains(e.target)) close(null); };
    const onKey = e => {
      const btns = $$("button:not([disabled])", menu), i = btns.indexOf(document.activeElement);
      if (e.key === "Escape"){ e.preventDefault(); close(null); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); const n = btns.length; btns[(i + (e.key === "ArrowDown" ? 1 : n - 1)) % n]?.focus(); }
    };
    menu.addEventListener("click", e => { const b = e.target.closest("button[data-id]"); if (b && !b.disabled) close(b.dataset.id); });
    setTimeout(() => { addEventListener("mousedown", outside, true); addEventListener("keydown", onKey, true); $("button:not([disabled])", menu)?.focus(); });
  });
}

/* A .zip file (stored, not compressed) from [{ name, bytes: Uint8Array, mtime: Date }]. */
function makeZip(entries){
  const crcTable = makeZip.table || (makeZip.table = Array.from({ length: 256 }, (_, n) => {
    let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
  }));
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const e of entries){
    const name = enc.encode(e.name), d = e.mtime || new Date(), crc = crc32(e.bytes), size = e.bytes.length;
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const head = (sig, extra) => { const h = new DataView(new ArrayBuffer(extra)); h.setUint32(0, sig, true); return h; };
    const local = head(0x04034b50, 30);
    local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(10, time, true); local.setUint16(12, date, true);
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true); local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, e.bytes);
    const c = head(0x02014b50, 46);
    c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + size;
  }
  const cSize = central.reduce((n, p) => n + p.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}
