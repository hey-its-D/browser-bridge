// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

(() => {
  if (window.__browserBridgeOverlay) return;

  const HOST_ID = "__browser_bridge_overlay_host__";
  const CURSOR_STYLE_ID = "__browser_bridge_cursor_style__";
  let lastX = Math.round(window.innerWidth / 2);
  let lastY = 48;
  let lastUserX = 0;
  let lastUserY = 0;
  let hasUserMouse = false;
  let arcSign = 1;
  let moveRafId = null;
  let cursorHideTimer = null;
  let currentState = "done";

  function ensureHost() {
    let host = document.getElementById(HOST_ID);
    if (host && host.shadowRoot) return host.shadowRoot;

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        @keyframes agy-spin {
          to { transform: rotate(360deg); }
        }
        @keyframes agy-ripple {
          0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.9; }
          100% { transform: translate(-50%, -50%) scale(2.2); opacity: 0; }
        }
        #frame {
          position: fixed;
          inset: 8px;
          border-radius: 18px;
          pointer-events: none;
          z-index: 2147483644;
          opacity: 0;
          box-shadow: 0 0 0 60px #000000, inset 0 0 24px 4px rgba(0, 0, 0, 0.35);
          transition: opacity 0.22s ease;
        }
        #frame.visible {
          opacity: 1;
        }
        .pill {
          position: fixed;
          top: 8px;
          left: 50%;
          transform: translateX(-50%) translateY(-120%);
          opacity: 0;
          pointer-events: none;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 5px 12px 6px 9px;
          border-radius: 0 0 16px 16px;
          background: #000000;
          color: #f3f4f6;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 12.5px;
          font-weight: 500;
          line-height: 1;
          white-space: nowrap;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
          transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
          user-select: none;
          z-index: 2147483647;
        }
        .pill.visible {
          opacity: 1;
          pointer-events: auto;
          transform: translateX(-50%) translateY(0);
        }
        .pill.paused {
          top: 12px;
          border-radius: 9999px;
          padding: 6px 10px 6px 8px;
          gap: 10px;
        }
        .pill.paused .text {
          font-weight: 700;
          color: #ffffff;
        }
        .subtext {
          display: none;
          color: #9ca3af;
          font-size: 12px;
          font-weight: 400;
        }
        .pill.paused .subtext {
          display: inline;
        }
        .done-btn {
          display: none;
          align-items: center;
          gap: 5px;
          border: none;
          border-radius: 9999px;
          padding: 6px 14px;
          background: #7c3aed;
          color: #ffffff;
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          pointer-events: auto;
          transition: background 0.15s ease;
        }
        .done-btn:hover {
          background: #6d28d9;
        }
        .pill.paused .done-btn {
          display: inline-flex;
        }
        .badge {
          width: 19px;
          height: 19px;
          border-radius: 9999px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          background: linear-gradient(135deg, #8b5cf6, #6366f1);
          color: #fff;
          font-size: 11px;
          font-weight: 700;
        }
        .pill.done .badge {
          background: linear-gradient(135deg, #10b981, #059669);
        }
        .pill.paused .badge {
          background: linear-gradient(135deg, #3b82f6, #1d4ed8);
        }
        .pill.error .badge {
          background: linear-gradient(135deg, #ef4444, #dc2626);
        }
        .spinner {
          width: 10px;
          height: 10px;
          border: 2px solid rgba(255, 255, 255, 0.3);
          border-top-color: #ffffff;
          border-radius: 50%;
          animation: agy-spin 0.75s linear infinite;
        }
        .text {
          max-width: 300px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .close {
          margin-left: 2px;
          width: 16px;
          height: 16px;
          border-radius: 9999px;
          border: none;
          background: transparent;
          color: #9ca3af;
          font-size: 13px;
          line-height: 1;
          cursor: pointer;
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 0;
        }
        .close:hover {
          background: rgba(255, 255, 255, 0.14);
          color: #ffffff;
        }
        #highlight {
          position: fixed;
          top: 0;
          left: 0;
          width: 0;
          height: 0;
          opacity: 0;
          pointer-events: none;
          border-radius: 6px;
          border: 2px solid rgba(139, 92, 246, 0.9);
          background: rgba(139, 92, 246, 0.1);
          box-shadow: 0 0 0 3px rgba(139, 92, 246, 0.18);
          transition: opacity 150ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1), width 180ms ease, height 180ms ease;
          z-index: 2147483645;
        }
        #highlight.visible {
          opacity: 1;
        }
        #cursor {
          position: fixed;
          top: 0;
          left: 0;
          opacity: 0;
          pointer-events: none;
          z-index: 2147483647;
          transform: translate3d(0px, 0px, 0px);
          transition: opacity 180ms ease;
          will-change: transform, opacity;
        }
        #cursor.visible {
          opacity: 1;
        }
        #cursor-inner {
          display: inline-flex;
          align-items: flex-start;
          transition: transform 90ms ease;
        }
        #cursor.clicking #cursor-inner {
          transform: scale(0.84);
        }
        #ripple {
          position: fixed;
          top: 0;
          left: 0;
          width: 24px;
          height: 24px;
          border-radius: 9999px;
          border: 2px solid #8b5cf6;
          background: rgba(139, 92, 246, 0.22);
          pointer-events: none;
          opacity: 0;
          z-index: 2147483646;
        }
        #ripple.active {
          animation: agy-ripple 420ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }
        #take-tip {
          position: fixed;
          top: 0;
          left: 0;
          opacity: 0;
          pointer-events: none;
          z-index: 2147483647;
          padding: 5px 10px;
          border-radius: 8px;
          background: rgba(17, 20, 26, 0.94);
          color: #f3f4f6;
          font-family: system-ui, -apple-system, sans-serif;
          font-size: 11.5px;
          font-weight: 500;
          white-space: nowrap;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.14);
          transform: translate3d(0px, 0px, 0px) translateX(-50%);
          transition: opacity 120ms ease;
        }
        #take-tip.visible {
          opacity: 1;
        }
      </style>
      <div id="frame"></div>
      <div id="highlight"></div>
      <div id="ripple"></div>
      <div id="cursor">
        <div id="cursor-inner">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" style="filter: drop-shadow(0 2px 5px rgba(0,0,0,0.45));">
            <path d="M4.5 3.5L19.5 11.2L12.6 13.4L9.8 20.2L4.5 3.5Z" fill="#8b5cf6" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
          </svg>
        </div>
      </div>
      <div id="take-tip">Click to take control</div>
      <div class="pill" id="pill">
        <span class="badge" id="badge"></span>
        <span class="text" id="text">AI Agent</span>
        <span class="subtext" id="subtext">AI Agent is paused</span>
        <button class="done-btn" id="done-btn" type="button">✓ Done</button>
        <button class="close" id="close" title="Tutup">×</button>
      </div>
    `;

    shadow.getElementById("done-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      window.__agyUserTakeControl = false;
      window.__agyUserResumed = true;
      window.__browserBridgeOverlay.update({
        state: "done",
        text: "AI Agent ready",
      });
    });

    shadow.getElementById("close").addEventListener("click", () => {
      window.__browserBridgeOverlay.hide();
    });

    (document.documentElement || document.body).appendChild(host);
    return shadow;
  }

  function setHandCursor(active) {
    let styleEl = document.getElementById(CURSOR_STYLE_ID);
    if (active) {
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = CURSOR_STYLE_ID;
        styleEl.textContent = "html, body, body * { cursor: pointer !important; }";
        (document.head || document.documentElement).appendChild(styleEl);
      }
    } else if (styleEl) {
      styleEl.remove();
    }
  }

  function scheduleCursorHide() {
    if (cursorHideTimer) clearTimeout(cursorHideTimer);
    cursorHideTimer = setTimeout(() => {
      const host = document.getElementById(HOST_ID);
      if (!host || !host.shadowRoot) return;
      host.shadowRoot.getElementById("cursor")?.classList.remove("visible");
      host.shadowRoot.getElementById("highlight")?.classList.remove("visible");
    }, 3200);
  }

  function positionTakeTip(x, y) {
    const host = document.getElementById(HOST_ID);
    const tip = host?.shadowRoot?.getElementById("take-tip");
    if (!tip) return;
    tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y + 18)}px, 0) translateX(-50%)`;
    tip.classList.add("visible");
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function handleUserPointerMove(e) {
    if (window.__agyDispatching) return;
    lastUserX = e.clientX;
    lastUserY = e.clientY;
    hasUserMouse = true;
    if (currentState !== "working" && currentState !== "done") return;
    positionTakeTip(e.clientX, e.clientY);
  }

  window.addEventListener("pointermove", handleUserPointerMove, true);
  window.addEventListener("mousemove", handleUserPointerMove, true);

  document.addEventListener(
    "pointerleave",
    () => {
      const host = document.getElementById(HOST_ID);
      host?.shadowRoot?.getElementById("take-tip")?.classList.remove("visible");
    },
    true
  );

  document.addEventListener(
    "mousedown",
    (e) => {
      if ((currentState !== "working" && currentState !== "done") || window.__agyDispatching) return;
      const host = document.getElementById(HOST_ID);
      if (e.target === host || (typeof e.composedPath === "function" && e.composedPath().includes(host))) return;
      window.__agyUserTakeControl = true;
      window.__agyUserResumed = false;
      host?.shadowRoot?.getElementById("take-tip")?.classList.remove("visible");
      window.__browserBridgeOverlay?.update({
        state: "paused",
        text: "You're in control",
      });
    },
    true
  );

  window.__browserBridgeOverlay = {
    update({ state = "working", text = "AI Agent bekerja..." } = {}) {
      currentState = state;
      const shadow = ensureHost();
      const pill = shadow.getElementById("pill");
      const badge = shadow.getElementById("badge");
      const label = shadow.getElementById("text");
      const frame = shadow.getElementById("frame");
      const tip = shadow.getElementById("take-tip");

      pill.classList.remove("working", "done", "paused", "error");
      pill.classList.add(state, "visible");

      if (state === "working" || state === "done") {
        setHandCursor(true);
        frame.classList.add("visible");
        if (hasUserMouse) {
          positionTakeTip(lastUserX, lastUserY);
        }
        if (state === "working") badge.innerHTML = '<span class="spinner"></span>';
        else badge.textContent = "✓";
      } else {
        setHandCursor(false);
        frame.classList.remove("visible");
        tip.classList.remove("visible");
        if (state === "paused") badge.textContent = "❚❚";
        else badge.textContent = "!";
      }

      label.textContent = text;
    },

    moveCursor(targetX, targetY, box = null) {
      const shadow = ensureHost();
      const cursor = shadow.getElementById("cursor");
      const highlight = shadow.getElementById("highlight");

      if (moveRafId) {
        cancelAnimationFrame(moveRafId);
        moveRafId = null;
      }

      const startX = lastX;
      const startY = lastY;

      if (!cursor.classList.contains("visible")) {
        cursor.style.transform = `translate3d(${Math.round(startX)}px, ${Math.round(startY)}px, 0)`;
        cursor.classList.add("visible");
      }

      if (box && box.width > 0 && box.height > 0) {
        highlight.style.transform = `translate3d(${Math.round(box.left)}px, ${Math.round(box.top)}px, 0)`;
        highlight.style.width = `${Math.round(box.width)}px`;
        highlight.style.height = `${Math.round(box.height)}px`;
        highlight.classList.add("visible");
      } else {
        highlight.classList.remove("visible");
      }

      const dx = targetX - startX;
      const dy = targetY - startY;
      const dist = Math.hypot(dx, dy);

      if (dist < 2) {
        lastX = targetX;
        lastY = targetY;
        cursor.style.transform = `translate3d(${Math.round(targetX)}px, ${Math.round(targetY)}px, 0)`;
        scheduleCursorHide();
        return;
      }

      const duration = Math.max(380, Math.min(620, dist * 0.6));
      const offset = Math.max(28, Math.min(95, dist * 0.22)) * arcSign;
      arcSign *= -1;
      const nx = -dy / dist;
      const ny = dx / dist;
      const ctrlX = (startX + targetX) / 2 + nx * offset;
      const ctrlY = (startY + targetY) / 2 + ny * offset;

      const t0 = performance.now();
      function step(now) {
        const raw = Math.min(1, (now - t0) / duration);
        const t = easeInOutCubic(raw);
        const inv = 1 - t;
        const cx = inv * inv * startX + 2 * inv * t * ctrlX + t * t * targetX;
        const cy = inv * inv * startY + 2 * inv * t * ctrlY + t * t * targetY;
        lastX = cx;
        lastY = cy;
        cursor.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0)`;
        if (raw < 1) {
          moveRafId = requestAnimationFrame(step);
        } else {
          moveRafId = null;
          lastX = targetX;
          lastY = targetY;
        }
      }
      moveRafId = requestAnimationFrame(step);
      scheduleCursorHide();
    },

    clickEffect(x, y) {
      const shadow = ensureHost();
      const cursor = shadow.getElementById("cursor");
      const ripple = shadow.getElementById("ripple");

      cursor.classList.add("clicking");
      setTimeout(() => cursor.classList.remove("clicking"), 130);

      ripple.style.left = `${Math.round(x)}px`;
      ripple.style.top = `${Math.round(y)}px`;
      ripple.classList.remove("active");
      void ripple.offsetWidth;
      ripple.classList.add("active");

      scheduleCursorHide();
    },

    clearHighlight() {
      const host = document.getElementById(HOST_ID);
      if (!host || !host.shadowRoot) return;
      host.shadowRoot.getElementById("highlight")?.classList.remove("visible");
    },

    hide() {
      currentState = "done";
      setHandCursor(false);
      if (moveRafId) {
        cancelAnimationFrame(moveRafId);
        moveRafId = null;
      }
      const host = document.getElementById(HOST_ID);
      if (!host || !host.shadowRoot) return;
      host.shadowRoot.getElementById("frame")?.classList.remove("visible");
      host.shadowRoot.getElementById("pill")?.classList.remove("visible");
      host.shadowRoot.getElementById("cursor")?.classList.remove("visible");
      host.shadowRoot.getElementById("highlight")?.classList.remove("visible");
      host.shadowRoot.getElementById("take-tip")?.classList.remove("visible");
    },
  };
})();
