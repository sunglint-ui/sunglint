const SHELL_STYLE_ID = "sunglint-desktop-shell-styles"

const SHELL_CSS = `
.bs-sim-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  user-select: none;
  border-radius: inherit;
  isolation: isolate;
}
.bs-sim-root:fullscreen,
.bs-sim-root:-webkit-full-screen,
.bs-sim-root[data-fullscreen="true"] {
  border-radius: 0 !important;
  width: 100vw;
  height: 100vh;
}
.bs-sim-root[data-pseudo-fullscreen="true"] {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100dvh;
  z-index: 99999;
  border-radius: 0 !important;
}
.bs-sim-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
}
.bs-sim-bg-layer {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}
.bs-sim-desktop-layer {
  position: absolute;
  inset: 0;
  z-index: 10;
  pointer-events: none;
}
.bs-sim-window {
  position: absolute;
  pointer-events: auto;
  border-radius: 11px;
  overflow: hidden;
  background: #121216;
  box-shadow: 0 28px 68px -14px rgba(0, 0, 0, 0.72), 0 0 0 0.5px rgba(255, 255, 255, 0.24);
  transition: box-shadow 140ms ease, opacity 140ms ease, transform 140ms ease;
}
.bs-sim-root[data-theme="light"] .bs-sim-window {
  background: #ffffff;
  box-shadow: 0 24px 60px -16px rgba(15, 23, 42, 0.3), 0 0 0 0.5px rgba(15, 23, 42, 0.16);
}
.bs-sim-window[data-translucent="true"],
.bs-sim-root[data-theme="light"] .bs-sim-window[data-translucent="true"] {
  background: transparent;
  backdrop-filter: blur(28px) saturate(185%);
  -webkit-backdrop-filter: blur(28px) saturate(185%);
}
.bs-sim-root[data-os="windows"] .bs-sim-window { border-radius: 8px; }
.bs-sim-root[data-os="linux"] .bs-sim-window { border-radius: 12px; }
.bs-sim-window[data-focused="false"] {
  box-shadow: 0 16px 40px -16px rgba(0, 0, 0, 0.52), 0 0 0 0.5px rgba(255, 255, 255, 0.12);
}
.bs-sim-root[data-theme="light"] .bs-sim-window[data-focused="false"] {
  box-shadow: 0 12px 32px -14px rgba(15, 23, 42, 0.18), 0 0 0 0.5px rgba(15, 23, 42, 0.1);
}
.bs-sim-window[data-maximized="true"] { border-radius: 0; }
.bs-sim-window[data-minimized="true"] {
  opacity: 0;
  pointer-events: none;
  transform: scale(0.92) translateY(28px);
}

/* Native Window Controls positioned in exact SafeArea */
.bs-sim-controls {
  position: absolute;
  top: 0;
  height: 44px;
  display: flex;
  align-items: center;
  z-index: 25;
  pointer-events: auto;
  transition: opacity 200ms ease-out;
}
.bs-sim-controls[data-hidden="true"] {
  opacity: 0;
  pointer-events: none;
}
.bs-sim-root[data-os="macos"] .bs-sim-controls { left: 0; padding-left: 16px; gap: 8px; }
.bs-sim-mac-dot {
  appearance: none;
  border: 0;
  width: 12px;
  height: 12px;
  border-radius: 999px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.22);
  transition: background 110ms ease;
}
.bs-sim-mac-dot svg { opacity: 0; transition: opacity 80ms ease; }
.bs-sim-controls:hover .bs-sim-mac-dot svg { opacity: 1; }
.bs-sim-mac-dot[data-kind="close"] { background: #ff5f57; }
.bs-sim-mac-dot[data-kind="minimize"] { background: #febc2e; }
.bs-sim-mac-dot[data-kind="maximize"] { background: #28c840; }
.bs-sim-window[data-focused="false"] .bs-sim-mac-dot { background: rgba(255, 255, 255, 0.22); }
.bs-sim-root[data-theme="light"] .bs-sim-window[data-focused="false"] .bs-sim-mac-dot { background: rgba(0, 0, 0, 0.14); }
.bs-sim-window[data-focused="false"] .bs-sim-controls:hover .bs-sim-mac-dot[data-kind="close"] { background: #ff5f57; }
.bs-sim-window[data-focused="false"] .bs-sim-controls:hover .bs-sim-mac-dot[data-kind="minimize"] { background: #febc2e; }
.bs-sim-window[data-focused="false"] .bs-sim-controls:hover .bs-sim-mac-dot[data-kind="maximize"] { background: #28c840; }

.bs-sim-root[data-os="windows"] .bs-sim-controls { right: 0; gap: 0; }
.bs-sim-win-btn {
  appearance: none;
  border: 0;
  width: 46px;
  height: 44px;
  padding: 0;
  background: transparent;
  color: #f4f4f5;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.bs-sim-root[data-theme="light"] .bs-sim-win-btn { color: #18181b; }
.bs-sim-win-btn:hover { background: rgba(255, 255, 255, 0.1); }
.bs-sim-root[data-theme="light"] .bs-sim-win-btn:hover { background: rgba(24, 24, 27, 0.08); }
.bs-sim-win-btn[data-kind="close"]:hover { background: #c42b1c; color: #ffffff; }

.bs-sim-root[data-os="linux"] .bs-sim-controls { right: 0; padding-right: 10px; gap: 6px; }
.bs-sim-linux-btn {
  appearance: none;
  border: 0;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  padding: 0;
  background: rgba(128, 128, 140, 0.24);
  color: #f4f4f5;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.bs-sim-root[data-theme="light"] .bs-sim-linux-btn { color: #18181b; background: rgba(24, 24, 27, 0.1); }
.bs-sim-linux-btn:hover { background: rgba(128, 128, 140, 0.4); }
.bs-sim-linux-btn[data-kind="close"]:hover { background: #e95420; color: #ffffff; }

.bs-sim-resize { position: absolute; z-index: 22; }
.bs-sim-resize[data-edge="n"] { top: -3px; left: 8px; right: 8px; height: 6px; cursor: ns-resize; }
.bs-sim-resize[data-edge="s"] { bottom: -3px; left: 8px; right: 8px; height: 6px; cursor: ns-resize; }
.bs-sim-resize[data-edge="w"] { left: -3px; top: 8px; bottom: 8px; width: 6px; cursor: ew-resize; }
.bs-sim-resize[data-edge="e"] { right: -3px; top: 8px; bottom: 8px; width: 6px; cursor: ew-resize; }
.bs-sim-resize[data-edge="nw"] { top: -4px; left: -4px; width: 10px; height: 10px; cursor: nwse-resize; }
.bs-sim-resize[data-edge="ne"] { top: -4px; right: -4px; width: 10px; height: 10px; cursor: nesw-resize; }
.bs-sim-resize[data-edge="sw"] { bottom: -4px; left: -4px; width: 10px; height: 10px; cursor: nesw-resize; }
.bs-sim-resize[data-edge="se"] { bottom: -4px; right: -4px; width: 10px; height: 10px; cursor: nwse-resize; }

/* Aggregated Sunglint Chrome & Overlay Canvas Layers */
.bs-sim-topbar-blur {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 28px;
  z-index: 59;
  pointer-events: none;
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
}
.bs-sim-root[data-os="linux"] .bs-sim-topbar-blur { height: 30px; }
.bs-sim-root[data-os="windows"] .bs-sim-topbar-blur { display: none; }

.bs-sim-dock-blur {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  height: 54px;
  border-radius: 18px;
  z-index: 59;
  pointer-events: none;
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
}
.bs-sim-root[data-os="linux"] .bs-sim-dock-blur { border-radius: 15px; }
.bs-sim-root[data-os="windows"] .bs-sim-dock-blur {
  left: 0;
  right: 0;
  bottom: 0;
  width: 100% !important;
  height: 46px;
  transform: none;
  border-radius: 0;
}

.bs-sim-topbar-layer {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 28px;
  z-index: 60;
}
.bs-sim-root[data-os="linux"] .bs-sim-topbar-layer { height: 30px; }
.bs-sim-topbar-layer[hidden] { display: none; }

.bs-sim-dock-layer {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  height: 92px;
  z-index: 60;
}
.bs-sim-root[data-os="windows"] .bs-sim-dock-layer {
  left: 0;
  right: 0;
  width: 100% !important;
  height: 46px;
  transform: none;
}

.bs-sim-overlay-layer {
  position: absolute;
  inset: 0;
  z-index: 90;
}
.bs-sim-overlay-layer[hidden] { display: none; }
`

export function ensureShellStyles(doc: Document): void {
  if (doc.getElementById(SHELL_STYLE_ID)) return
  const style = doc.createElement("style")
  style.id = SHELL_STYLE_ID
  style.textContent = SHELL_CSS
  doc.head.append(style)
}
