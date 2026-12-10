// 0. "Do Not Press" Button
const dangerBtn = document.getElementById("danger-btn");
if (dangerBtn) {
  dangerBtn.addEventListener("click", () => {
    window.location.href = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1";
  });
}

// 1. Attention-Map Bio (zero clutter at rest)
const bio = document.getElementById("attention-bio");
if (bio) {
  const words = bio.textContent.trim().split(/\s+/);
  const attnMap = {
    0: { 1: 0.7, 3: 0.5, 9: 0.5 },
    1: { 0: 0.6, 3: 0.8, 9: 0.6 },
    3: { 5: 0.6, 6: 0.7, 7: 0.9 },
    5: { 6: 0.95, 7: 0.75, 3: 0.35 },
    6: { 5: 0.92, 7: 0.85, 9: 0.4 },
    7: { 5: 0.85, 6: 0.9, 3: 0.55 },
    9: { 10: 0.6, 11: 0.75, 12: 0.95 },
    10: { 11: 0.9, 12: 0.8 },
    11: { 10: 0.85, 12: 0.92 },
    12: { 9: 0.85, 10: 0.7, 11: 0.85, 7: 0.45 },
  };

  bio.textContent = "";
  const tokenEls = words.map((word, idx) => {
    const span = document.createElement("span");
    span.className = "attn-tok";
    span.tabIndex = 0;
    span.textContent = word;
    bio.appendChild(span);
    if (idx < words.length - 1) bio.appendChild(document.createTextNode(" "));
    return span;
  });

  function highlight(src) {
    const weights = attnMap[src] || { [src]: 1 };
    tokenEls.forEach((el, idx) => {
      const w = idx === src ? 1 : (weights[idx] || 0.06);
      el.style.backgroundColor = `color-mix(in srgb, var(--link) ${Math.round(w * 28)}%, transparent)`;
    });
  }

  function clear() {
    tokenEls.forEach((el) => {
      el.style.backgroundColor = "";
    });
  }

  tokenEls.forEach((el, idx) => {
    el.addEventListener("mouseenter", () => highlight(idx));
    el.addEventListener("focus", () => highlight(idx));
    el.addEventListener("click", () => highlight(idx));
    el.addEventListener("blur", clear);
  });
  bio.addEventListener("mouseleave", clear);
}

// 2. Reading Progress Bar (post pages)
const progressBar = document.getElementById("read-progress");
if (progressBar) {
  let rafPending = false;
  const updateProgress = () => {
    rafPending = false;
    const doc = document.documentElement;
    const max = doc.scrollHeight - window.innerHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0;
    progressBar.style.width = `${pct.toFixed(1)}%`;
  };
  window.addEventListener("scroll", () => {
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(updateProgress);
    }
  }, { passive: true });
  updateProgress();
}

// 3. Distill-Style Sidenotes
const sidenotes = document.querySelectorAll("article .sn[data-note]");
if (sidenotes.length) {
  sidenotes.forEach((trigger) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sn-trigger";
    btn.textContent = trigger.textContent;
    btn.setAttribute("aria-expanded", "false");

    const noteText = trigger.dataset.note;
    trigger.replaceWith(btn);

    let box = null;
    btn.addEventListener("click", () => {
      if (box) {
        box.remove();
        box = null;
        btn.setAttribute("aria-expanded", "false");
        return;
      }
      box = document.createElement("aside");
      box.className = "sidenote-box";
      box.textContent = noteText;
      const host = btn.closest("p, li") || btn.parentElement;
      host.insertAdjacentElement("afterend", box);
      btn.setAttribute("aria-expanded", "true");
    });
  });
}

// 4. Ctrl+K Command Palette
const cmdkDialog = document.getElementById("cmdk-dialog");
if (cmdkDialog) {
  const cmdkOpen = document.getElementById("cmdk-open");
  const cmdkClose = document.getElementById("cmdk-close");
  const cmdkInput = document.getElementById("cmdk-input");
  const cmdkResults = document.getElementById("cmdk-results");

  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || "");
  if (cmdkOpen && isMac) cmdkOpen.textContent = "⌘ K";

  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = cmdkDialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    cmdkDialog.addEventListener("pointerdown", (e) => { pressedOutside = outside(e); });
    cmdkDialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e)) cmdkDialog.close();
      pressedOutside = false;
    });
  }

  let siteItems = [];
  try {
    const raw = JSON.parse(document.getElementById("site-search-data")?.textContent || "{}");
    siteItems = [
      ...(raw.posts || []),
      ...(raw.projects || []),
      { title: "All Projects Timeline", url: "/projects/", kind: "Page" },
      { title: "Home", url: "/", kind: "Page" },
      { title: "Toggle Light / Dark theme", action: "theme", kind: "Action" },
      { title: "GitHub (boldbug1)", url: "https://github.com/boldbug1", kind: "Link" },
      { title: "X (@boldbug_dev)", url: "https://x.com/boldbug_dev", kind: "Link" },
    ];
  } catch {}

  let filtered = siteItems;
  let activeIdx = 0;

  function runItem(item) {
    if (!item) return;
    cmdkDialog.close();
    if (item.action === "theme") {
      document.getElementById("theme-toggle")?.click();
    } else if (item.url) {
      if (item.url.startsWith("http")) {
        window.open(item.url, "_blank", "noopener,noreferrer");
      } else {
        window.location.href = item.url;
      }
    }
  }

  function renderResults() {
    const q = cmdkInput.value.trim().toLowerCase();
    filtered = siteItems.filter(
      (it) => it.title.toLowerCase().includes(q) || (it.kind && it.kind.toLowerCase().includes(q))
    );
    if (activeIdx >= filtered.length) activeIdx = Math.max(0, filtered.length - 1);

    cmdkResults.innerHTML = "";
    if (!filtered.length) {
      const empty = document.createElement("li");
      empty.className = "cmdk-empty";
      empty.textContent = "No matches";
      cmdkResults.appendChild(empty);
      return;
    }

    filtered.forEach((item, idx) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cmdk-item";
      if (idx === activeIdx) btn.setAttribute("aria-selected", "true");

      const titleSpan = document.createElement("span");
      titleSpan.textContent = item.title;
      const kindSpan = document.createElement("span");
      kindSpan.className = "cmdk-kind";
      kindSpan.textContent = item.kind || "";

      btn.append(titleSpan, kindSpan);
      btn.addEventListener("click", () => runItem(item));
      li.appendChild(btn);
      cmdkResults.appendChild(li);
    });
  }

  function openPalette() {
    cmdkInput.value = "";
    activeIdx = 0;
    renderResults();
    cmdkDialog.showModal();
    cmdkInput.focus();
  }

  cmdkOpen?.addEventListener("click", openPalette);
  cmdkClose?.addEventListener("click", () => cmdkDialog.close());
  cmdkInput.addEventListener("input", () => {
    activeIdx = 0;
    renderResults();
  });

  cmdkInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length) activeIdx = (activeIdx + 1) % filtered.length;
      renderResults();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length) activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
      renderResults();
    } else if (e.key === "Enter" && filtered[activeIdx]) {
      e.preventDefault();
      runItem(filtered[activeIdx]);
    }
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (cmdkDialog.open) {
        cmdkDialog.close();
      } else {
        openPalette();
      }
    }
  });
}
