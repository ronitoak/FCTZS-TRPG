// マップ作成：方眼紙に壁・家具・テキストを置いて PNG を書き出す（端末内）
"use strict";

(() => {
  const OBJECT_DEFS = {
    chair: { w: 1, h: 1, label: "椅子" },
    desk: { w: 2, h: 1, label: "机" },
    shelf: { w: 2, h: 1, label: "棚" },
    bed: { w: 2, h: 1, label: "ベッド" },
    text: { w: 2, h: 1, label: "テキスト" }
  };
  const FURNITURE_TOOLS = new Set(["chair", "desk", "shelf", "bed"]);
  const RESIZABLE = new Set(["desk", "shelf"]);
  const WALL_TOOLS = new Set(["wall", "wall-thin"]);
  const MIN_SIZE = 4;
  const MAX_SIZE = 40;
  const EXPORT_CELL = 48;
  const EXPORT_PAD = 24;

  const canvas = document.getElementById("map-canvas");
  const colsEl = document.getElementById("map-cols");
  const rowsEl = document.getElementById("map-rows");
  const rotateBtn = document.getElementById("map-rotate");
  const undoBtn = document.getElementById("map-undo");
  const clearBtn = document.getElementById("map-clear");
  const saveBtn = document.getElementById("map-save");
  const textInput = document.getElementById("map-text-input");
  const toolButtons = [...document.querySelectorAll(".map-maker-tool")];
  if (!canvas) return;

  let cols = 16;
  let rows = 12;
  let tool = "wall";
  let stampRot = 0;
  let selectedId = null;
  let walls = new Map();
  let objects = [];
  let nextId = 1;
  let undoStack = [];
  let hover = null;
  let drag = null;
  let lastPointer = null;
  let metrics = { pad: 18, cell: 28, width: 0, height: 0 };

  function clampSize(n) {
    const v = Math.floor(Number(n));
    if (!Number.isFinite(v)) return MIN_SIZE;
    return Math.min(MAX_SIZE, Math.max(MIN_SIZE, v));
  }

  function wallKey(kind, x, y) {
    return `${kind}:${x}:${y}`;
  }

  function parseWallKey(key) {
    const [kind, xs, ys] = String(key).split(":");
    return { kind, x: Number(xs), y: Number(ys) };
  }

  function wallStyleForTool() {
    return tool === "wall-thin" ? "thin" : "thick";
  }

  function objSize(obj) {
    const w = Math.max(1, Math.floor(Number(obj?.w) || 0));
    const h = Math.max(1, Math.floor(Number(obj?.h) || 0));
    if (obj?.w != null && obj?.h != null) return { w, h };
    const def = OBJECT_DEFS[obj?.type] || { w: 1, h: 1 };
    const quarter = ((Number(obj?.rot) % 360) + 360) % 360;
    if (quarter === 90 || quarter === 270) return { w: def.h, h: def.w };
    return { w: def.w, h: def.h };
  }

  function defaultSize(type, rot) {
    return objSize({ type, rot, w: OBJECT_DEFS[type]?.w, h: OBJECT_DEFS[type]?.h });
  }

  function cloneState() {
    return {
      cols,
      rows,
      walls: [...walls.entries()],
      objects: objects.map((o) => ({ ...o })),
      nextId,
      selectedId
    };
  }

  function restoreState(state) {
    cols = state.cols;
    rows = state.rows;
    walls = new Map(state.walls);
    objects = state.objects.map((o) => ({ ...o }));
    nextId = state.nextId;
    selectedId = state.selectedId;
    if (colsEl) colsEl.value = String(cols);
    if (rowsEl) rowsEl.value = String(rows);
    syncTextField();
    layoutCanvas();
    draw();
  }

  function pushUndo() {
    undoStack.push(cloneState());
    if (undoStack.length > 60) undoStack.shift();
  }

  function undo() {
    const prev = undoStack.pop();
    if (!prev) {
      Utils.showToast("戻す操作はありません", "info");
      return;
    }
    drag = null;
    restoreState(prev);
  }

  function cellsFree(x, y, w, h, ignoreId = null) {
    if (x < 0 || y < 0 || x + w > cols || y + h > rows) return false;
    return objects.every((o) => {
      if (ignoreId != null && o.id === ignoreId) return true;
      const size = objSize(o);
      return x + w <= o.x || o.x + size.w <= x || y + h <= o.y || o.y + size.h <= y;
    });
  }

  function objectAtCell(cx, cy) {
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i];
      const size = objSize(o);
      if (cx >= o.x && cx < o.x + size.w && cy >= o.y && cy < o.y + size.h) return o;
    }
    return null;
  }

  function selectedObject() {
    return objects.find((o) => o.id === selectedId) || null;
  }

  function rectFromCells(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
      x,
      y,
      w: Math.abs(b.x - a.x) + 1,
      h: Math.abs(b.y - a.y) + 1
    };
  }

  function layoutCanvas() {
    const wrap = canvas.parentElement;
    const avail = Math.max(260, (wrap?.clientWidth || 640) - 4);
    const pad = 18;
    const cell = Math.max(18, Math.min(36, Math.floor((avail - pad * 2) / cols)));
    metrics = {
      pad,
      cell,
      width: cols * cell + pad * 2,
      height: rows * cell + pad * 2
    };
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.style.width = `${metrics.width}px`;
    canvas.style.height = `${metrics.height}px`;
    canvas.width = Math.round(metrics.width * dpr);
    canvas.height = Math.round(metrics.height * dpr);
  }

  function eventPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ev.clientX - rect.left,
      y: ev.clientY - rect.top
    };
  }

  function cellAt(px, py) {
    const { pad, cell } = metrics;
    const cx = Math.floor((px - pad) / cell);
    const cy = Math.floor((py - pad) / cell);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return null;
    return { x: cx, y: cy };
  }

  function nearestEdge(px, py, moveX = 0, moveY = 0) {
    const { pad, cell } = metrics;
    const gx = (px - pad) / cell;
    const gy = (py - pad) / cell;
    if (gx < -0.2 || gy < -0.2 || gx > cols + 0.2 || gy > rows + 0.2) return null;

    const distV = Math.abs(gx - Math.round(gx)) * cell;
    const distH = Math.abs(gy - Math.round(gy)) * cell;
    const threshold = Math.max(9, cell * 0.34);
    const preferH = Math.abs(moveX) > Math.abs(moveY) + 1;
    const preferV = Math.abs(moveY) > Math.abs(moveX) + 1;

    const tryV = () => {
      if (distV > threshold) return null;
      const x = Math.round(gx);
      let y = Math.floor(gy);
      if (y < 0) y = 0;
      if (y >= rows) y = rows - 1;
      if (x < 0 || x > cols) return null;
      return { kind: "v", x, y };
    };
    const tryH = () => {
      if (distH > threshold) return null;
      let x = Math.floor(gx);
      const y = Math.round(gy);
      if (x < 0) x = 0;
      if (x >= cols) x = cols - 1;
      if (y < 0 || y > rows) return null;
      return { kind: "h", x, y };
    };

    if (preferH) return tryH() || tryV();
    if (preferV) return tryV() || tryH();
    if (distV <= distH) return tryV() || tryH();
    return tryH() || tryV();
  }

  function applyEdge(edge, erase, style = "thick") {
    if (!edge) return false;
    const key = wallKey(edge.kind, edge.x, edge.y);
    if (erase) {
      if (!walls.has(key)) return false;
      walls.delete(key);
      return true;
    }
    if (walls.get(key) === style) return false;
    walls.set(key, style);
    return true;
  }

  function handleSize() {
    return Math.max(8, metrics.cell * 0.22);
  }

  function objectPixelRect(obj) {
    const size = objSize(obj);
    return {
      x: metrics.pad + obj.x * metrics.cell,
      y: metrics.pad + obj.y * metrics.cell,
      w: size.w * metrics.cell,
      h: size.h * metrics.cell
    };
  }

  function resizeHandles(obj) {
    if (!obj || !RESIZABLE.has(obj.type)) return [];
    const box = objectPixelRect(obj);
    return [
      { id: "nw", x: box.x, y: box.y, cursor: "nwse-resize" },
      { id: "ne", x: box.x + box.w, y: box.y, cursor: "nesw-resize" },
      { id: "sw", x: box.x, y: box.y + box.h, cursor: "nesw-resize" },
      { id: "se", x: box.x + box.w, y: box.y + box.h, cursor: "nwse-resize" }
    ];
  }

  function hitHandle(px, py) {
    const obj = selectedObject();
    if (!obj) return null;
    const reach = handleSize();
    for (const handle of resizeHandles(obj)) {
      if (Math.abs(px - handle.x) <= reach && Math.abs(py - handle.y) <= reach) {
        return handle;
      }
    }
    return null;
  }

  function resizeFromHandle(obj, handleId, cell) {
    const start = drag.start;
    const anchor = {
      nw: { x: start.x + start.w - 1, y: start.y + start.h - 1 },
      ne: { x: start.x, y: start.y + start.h - 1 },
      sw: { x: start.x + start.w - 1, y: start.y },
      se: { x: start.x, y: start.y }
    }[handleId];
    if (!anchor || !cell) return false;
    const rect = rectFromCells(anchor, cell);
    if (!cellsFree(rect.x, rect.y, rect.w, rect.h, obj.id)) return false;
    obj.x = rect.x;
    obj.y = rect.y;
    obj.w = rect.w;
    obj.h = rect.h;
    return true;
  }

  function stampText() {
    const value = String(textInput?.value || "").trim();
    return value || "テキスト";
  }

  function syncTextField() {
    if (!textInput) return;
    const obj = selectedObject();
    if (obj?.type === "text") {
      if (document.activeElement !== textInput) {
        textInput.value = obj.text || "";
      }
    }
  }

  function rotateSelectedOrStamp() {
    const obj = selectedObject();
    if (obj) {
      if (obj.type === "text") {
        Utils.showToast("テキストは回転できません", "info");
        return;
      }
      const nextRot = (Number(obj.rot || 0) + 90) % 360;
      const next = { ...obj, rot: nextRot, w: obj.h, h: obj.w };
      if (obj.type === "chair") {
        next.w = 1;
        next.h = 1;
      }
      const size = objSize(next);
      if (!cellsFree(obj.x, obj.y, size.w, size.h, obj.id)) {
        Utils.showToast("回転すると他の家具や枠に重なります", "info");
        return;
      }
      pushUndo();
      obj.rot = nextRot;
      obj.w = size.w;
      obj.h = size.h;
      draw();
      return;
    }
    stampRot = (stampRot + 90) % 360;
    draw();
  }

  function createObject(type, cell, extra = {}) {
    const size = extra.w != null && extra.h != null
      ? { w: extra.w, h: extra.h }
      : defaultSize(type, extra.rot ?? stampRot);
    if (!cellsFree(cell.x, cell.y, size.w, size.h)) return null;
    const obj = {
      id: nextId,
      type,
      x: cell.x,
      y: cell.y,
      w: size.w,
      h: size.h,
      rot: extra.rot ?? stampRot,
      ...extra
    };
    obj.w = size.w;
    obj.h = size.h;
    objects.push(obj);
    selectedId = nextId;
    nextId += 1;
    return obj;
  }

  function placeNew(type, cell) {
    if (!cell) return false;
    if (type === "text") {
      const obj = createObject("text", cell, { rot: 0, text: stampText() });
      if (!obj) {
        const small = createObject("text", cell, { rot: 0, w: 1, h: 1, text: stampText() });
        if (!small) {
          Utils.showToast("ここには置けません", "info");
          return false;
        }
        syncTextField();
        return true;
      }
      syncTextField();
      return true;
    }
    if (RESIZABLE.has(type)) {
      const obj = createObject(type, cell, { w: 1, h: 1, rot: 0 });
      if (!obj) {
        Utils.showToast("ここには置けません", "info");
        return false;
      }
      return true;
    }
    const obj = createObject(type, cell);
    if (!obj) {
      Utils.showToast("ここには置けません", "info");
      return false;
    }
    return true;
  }

  function finalizePlaceSize(obj) {
    if (!obj || !RESIZABLE.has(obj.type)) return;
    if (obj.w > 1 || obj.h > 1) return;
    if (cellsFree(obj.x, obj.y, 2, 1, obj.id)) {
      obj.w = 2;
      obj.h = 1;
      return;
    }
    if (cellsFree(obj.x, obj.y, 1, 2, obj.id)) {
      obj.w = 1;
      obj.h = 2;
    }
  }

  function eraseAt(px, py, moveX, moveY) {
    const cell = cellAt(px, py);
    if (cell) {
      const obj = objectAtCell(cell.x, cell.y);
      if (obj) {
        objects = objects.filter((o) => o.id !== obj.id);
        if (selectedId === obj.id) selectedId = null;
        syncTextField();
        return true;
      }
    }
    return applyEdge(nearestEdge(px, py, moveX, moveY), true);
  }

  function clipToGrid() {
    walls = new Map([...walls.entries()].filter(([key]) => {
      const edge = parseWallKey(key);
      if (edge.kind === "h") return edge.x >= 0 && edge.x < cols && edge.y >= 0 && edge.y <= rows;
      if (edge.kind === "v") return edge.x >= 0 && edge.x <= cols && edge.y >= 0 && edge.y < rows;
      return false;
    }));
    objects = objects.filter((o) => {
      const size = objSize(o);
      return o.x >= 0 && o.y >= 0 && o.x + size.w <= cols && o.y + size.h <= rows;
    });
    if (selectedId != null && !objects.some((o) => o.id === selectedId)) selectedId = null;
  }

  function roundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawChair(ctx, w, h) {
    roundedRect(ctx, w * 0.14, h * 0.28, w * 0.72, h * 0.58, w * 0.1);
    ctx.fillStyle = "#7b9a6b";
    ctx.fill();
    ctx.strokeStyle = "#4f6844";
    ctx.lineWidth = Math.max(1.2, w * 0.05);
    ctx.stroke();
    roundedRect(ctx, w * 0.1, h * 0.08, w * 0.8, h * 0.26, w * 0.08);
    ctx.fillStyle = "#5f7d52";
    ctx.fill();
    ctx.stroke();
  }

  function drawDesk(ctx, pw, ph, gw, gh) {
    roundedRect(ctx, pw * 0.06, ph * 0.1, pw * 0.88, ph * 0.8, Math.min(pw, ph) * 0.06);
    ctx.fillStyle = "#c9a36a";
    ctx.fill();
    ctx.strokeStyle = "#8a6a3c";
    ctx.lineWidth = Math.max(1, Math.min(pw, ph) * 0.04);
    ctx.stroke();
    ctx.strokeStyle = "#b0894c";
    ctx.lineWidth = Math.max(1, Math.min(pw, ph) * 0.025);
    if (gw >= gh) {
      for (let i = 1; i < gw; i++) {
        const x = (pw / gw) * i;
        ctx.beginPath();
        ctx.moveTo(x, ph * 0.18);
        ctx.lineTo(x, ph * 0.82);
        ctx.stroke();
      }
    } else {
      for (let i = 1; i < gh; i++) {
        const y = (ph / gh) * i;
        ctx.beginPath();
        ctx.moveTo(pw * 0.12, y);
        ctx.lineTo(pw * 0.88, y);
        ctx.stroke();
      }
    }
  }

  function drawShelf(ctx, pw, ph, gw, gh) {
    roundedRect(ctx, pw * 0.06, ph * 0.08, pw * 0.88, ph * 0.84, Math.min(pw, ph) * 0.05);
    ctx.fillStyle = "#8d6a45";
    ctx.fill();
    ctx.strokeStyle = "#5c4228";
    ctx.lineWidth = Math.max(1, Math.min(pw, ph) * 0.04);
    ctx.stroke();
    ctx.strokeStyle = "#c8a882";
    ctx.lineWidth = Math.max(1, Math.min(pw, ph) * 0.03);
    const count = Math.max(gw, gh);
    if (gw >= gh) {
      for (let i = 1; i < count; i++) {
        const x = (pw / gw) * i;
        ctx.beginPath();
        ctx.moveTo(x, ph * 0.14);
        ctx.lineTo(x, ph * 0.86);
        ctx.stroke();
      }
    } else {
      for (let i = 1; i < count; i++) {
        const y = (ph / gh) * i;
        ctx.beginPath();
        ctx.moveTo(pw * 0.12, y);
        ctx.lineTo(pw * 0.88, y);
        ctx.stroke();
      }
    }
  }

  function drawBed(ctx, w, h) {
    roundedRect(ctx, w * 0.08, h * 0.14, w * 0.84, h * 0.72, h * 0.1);
    ctx.fillStyle = "#d7c4a3";
    ctx.fill();
    ctx.strokeStyle = "#8d7352";
    ctx.lineWidth = Math.max(1, h * 0.045);
    ctx.stroke();
    roundedRect(ctx, w * 0.12, h * 0.22, w * 0.22, h * 0.56, h * 0.08);
    ctx.fillStyle = "#f4eee4";
    ctx.fill();
    ctx.strokeStyle = "#cbbca8";
    ctx.lineWidth = Math.max(1, h * 0.03);
    ctx.stroke();
    ctx.fillStyle = "#8aa4c4";
    ctx.fillRect(w * 0.38, h * 0.2, w * 0.5, h * 0.6);
  }

  function drawTextLabel(ctx, obj, cell, pad) {
    const size = objSize(obj);
    const x = pad + obj.x * cell;
    const y = pad + obj.y * cell;
    const pw = size.w * cell;
    const ph = size.h * cell;
    ctx.fillStyle = "#1a1a1a";
    const fontSize = Math.max(11, Math.min(ph * 0.42, pw * 0.22, 22));
    ctx.font = `600 ${fontSize}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(obj.text || ""), x + pw / 2, y + ph / 2, pw * 0.92);
  }

  function drawObject(ctx, obj, cell, pad, showChrome) {
    const size = objSize(obj);
    const x = pad + obj.x * cell;
    const y = pad + obj.y * cell;
    const pw = size.w * cell;
    const ph = size.h * cell;

    if (obj.type === "text") {
      drawTextLabel(ctx, obj, cell, pad);
    } else if (obj.type === "chair") {
      ctx.save();
      ctx.translate(x + pw / 2, y + ph / 2);
      ctx.rotate((Number(obj.rot || 0) * Math.PI) / 180);
      ctx.translate(-pw / 2, -ph / 2);
      drawChair(ctx, pw, ph);
      ctx.restore();
    } else if (obj.type === "bed") {
      ctx.save();
      ctx.translate(x + pw / 2, y + ph / 2);
      const bedRot = Number(obj.rot || 0);
      ctx.rotate((bedRot * Math.PI) / 180);
      const localW = bedRot % 180 === 90 ? ph : pw;
      const localH = bedRot % 180 === 90 ? pw : ph;
      ctx.translate(-localW / 2, -localH / 2);
      drawBed(ctx, localW, localH);
      ctx.restore();
    } else if (obj.type === "desk") {
      ctx.save();
      ctx.translate(x, y);
      drawDesk(ctx, pw, ph, size.w, size.h);
      ctx.restore();
    } else if (obj.type === "shelf") {
      ctx.save();
      ctx.translate(x, y);
      drawShelf(ctx, pw, ph, size.w, size.h);
      ctx.restore();
    }

    if (showChrome && obj.id === selectedId) {
      ctx.save();
      ctx.strokeStyle = "#2b6cb0";
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 2, y + 2, pw - 4, ph - 4);
      ctx.restore();
      if (RESIZABLE.has(obj.type)) {
        ctx.fillStyle = "#fff";
        ctx.strokeStyle = "#2b6cb0";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        const hs = handleSize() / 2;
        for (const handle of resizeHandles(obj)) {
          ctx.fillRect(handle.x - hs, handle.y - hs, hs * 2, hs * 2);
          ctx.strokeRect(handle.x - hs, handle.y - hs, hs * 2, hs * 2);
        }
      }
    }
  }

  function drawGrid(ctx, cell, pad, gridCols, gridRows) {
    const width = gridCols * cell;
    const height = gridRows * cell;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width + pad * 2, height + pad * 2);

    ctx.save();
    ctx.translate(pad, pad);
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    for (let i = 0; i <= gridCols; i++) {
      ctx.beginPath();
      ctx.moveTo(i * cell, 0);
      ctx.lineTo(i * cell, height);
      ctx.stroke();
    }
    for (let j = 0; j <= gridRows; j++) {
      ctx.beginPath();
      ctx.moveTo(0, j * cell);
      ctx.lineTo(width, j * cell);
      ctx.stroke();
    }
    ctx.strokeStyle = "#cbd5e0";
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= gridCols; i += 5) {
      ctx.beginPath();
      ctx.moveTo(i * cell, 0);
      ctx.lineTo(i * cell, height);
      ctx.stroke();
    }
    for (let j = 0; j <= gridRows; j += 5) {
      ctx.beginPath();
      ctx.moveTo(0, j * cell);
      ctx.lineTo(width, j * cell);
      ctx.stroke();
    }
    ctx.restore();
  }

  function strokeWall(ctx, cell, pad, key, lineWidth) {
    const edge = parseWallKey(key);
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    if (edge.kind === "h") {
      ctx.moveTo(pad + edge.x * cell, pad + edge.y * cell);
      ctx.lineTo(pad + (edge.x + 1) * cell, pad + edge.y * cell);
    } else {
      ctx.moveTo(pad + edge.x * cell, pad + edge.y * cell);
      ctx.lineTo(pad + edge.x * cell, pad + (edge.y + 1) * cell);
    }
    ctx.stroke();
  }

  function drawWalls(ctx, cell, pad, wallMap) {
    const thinW = Math.max(1, cell * 0.03);
    const thickW = Math.max(4.5, cell * 0.18);
    ctx.save();
    ctx.strokeStyle = "#4a5568";
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    for (const [key, style] of wallMap) {
      if (style === "thin") strokeWall(ctx, cell, pad, key, thinW);
    }
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = "#1a1a1a";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const [key, style] of wallMap) {
      if (style !== "thin") strokeWall(ctx, cell, pad, key, thickW);
    }
    ctx.restore();
  }

  function drawGhost(ctx) {
    if (!hover || drag) return;
    if (!FURNITURE_TOOLS.has(tool) && tool !== "text") return;
    if (objectAtCell(hover.x, hover.y)) return;
    const type = tool === "text" ? "text" : tool;
    const size = defaultSize(type, type === "text" ? 0 : stampRot);
    const ghost = {
      id: -1,
      type,
      x: hover.x,
      y: hover.y,
      w: size.w,
      h: size.h,
      rot: type === "text" ? 0 : stampRot,
      text: type === "text" ? stampText() : ""
    };
    const ok = cellsFree(hover.x, hover.y, size.w, size.h);
    ctx.save();
    ctx.globalAlpha = 0.4;
    drawObject(ctx, ghost, metrics.cell, metrics.pad, false);
    ctx.restore();
    if (!ok) {
      ctx.save();
      ctx.fillStyle = "rgba(229, 62, 62, 0.18)";
      ctx.fillRect(
        metrics.pad + hover.x * metrics.cell,
        metrics.pad + hover.y * metrics.cell,
        size.w * metrics.cell,
        size.h * metrics.cell
      );
      ctx.restore();
    }
  }

  function paintScene(ctx, cell, pad, gridCols, gridRows, wallMap, furniture, withChrome) {
    drawGrid(ctx, cell, pad, gridCols, gridRows);
    for (const obj of furniture) {
      drawObject(ctx, obj, cell, pad, withChrome);
    }
    drawWalls(ctx, cell, pad, wallMap);
    if (withChrome) drawGhost(ctx);
  }

  function draw() {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, metrics.width, metrics.height);
    paintScene(ctx, metrics.cell, metrics.pad, cols, rows, walls, objects, true);
  }

  function cursorForPoint(px, py) {
    const handle = hitHandle(px, py);
    if (handle) return handle.cursor;
    const cell = cellAt(px, py);
    const hit = cell ? objectAtCell(cell.x, cell.y) : null;
    if (hit && !WALL_TOOLS.has(tool) && tool !== "erase") return "grab";
    if (tool === "erase") return "cell";
    if (tool === "select") return "default";
    return "crosshair";
  }

  function setTool(next) {
    tool = next;
    for (const btn of toolButtons) {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    canvas.style.cursor = tool === "erase" ? "cell" : "crosshair";
    draw();
  }

  function beginDrag(mode, extra) {
    drag = extra;
    drag.mode = mode;
    drag.changed = extra.changed || false;
  }

  function onPointerDown(ev) {
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    canvas.setPointerCapture?.(ev.pointerId);
    const pt = eventPoint(ev);
    lastPointer = pt;
    hover = cellAt(pt.x, pt.y);
    const handle = hitHandle(pt.x, pt.y);
    const hit = hover ? objectAtCell(hover.x, hover.y) : null;

    if (handle && selectedObject()) {
      const obj = selectedObject();
      pushUndo();
      beginDrag("resize", {
        id: obj.id,
        handle: handle.id,
        start: { x: obj.x, y: obj.y, w: obj.w, h: obj.h },
        changed: false
      });
      draw();
      return;
    }

    if (WALL_TOOLS.has(tool)) {
      pushUndo();
      const changed = applyEdge(nearestEdge(pt.x, pt.y), false, wallStyleForTool());
      if (!changed) undoStack.pop();
      beginDrag("wall", { changed });
      draw();
      return;
    }

    if (tool === "erase") {
      pushUndo();
      const changed = eraseAt(pt.x, pt.y, 0, 0);
      if (!changed) undoStack.pop();
      beginDrag("erase", { changed });
      draw();
      return;
    }

    if (hit) {
      selectedId = hit.id;
      syncTextField();
      pushUndo();
      beginDrag("move", {
        id: hit.id,
        offsetX: hover.x - hit.x,
        offsetY: hover.y - hit.y,
        changed: false
      });
      canvas.style.cursor = "grabbing";
      draw();
      return;
    }

    if (tool === "select") {
      selectedId = null;
      syncTextField();
      draw();
      return;
    }

    if (tool === "text" || FURNITURE_TOOLS.has(tool)) {
      pushUndo();
      const placed = placeNew(tool, hover);
      if (!placed) {
        undoStack.pop();
        draw();
        return;
      }
      const obj = selectedObject();
      if (obj && RESIZABLE.has(obj.type)) {
        beginDrag("place", {
          id: obj.id,
          anchor: { x: hover.x, y: hover.y },
          changed: true
        });
      } else {
        beginDrag("place", { id: obj?.id, changed: true });
      }
      draw();
    }
  }

  function onPointerMove(ev) {
    const pt = eventPoint(ev);
    const prev = lastPointer;
    lastPointer = pt;
    hover = cellAt(pt.x, pt.y);

    if (!drag) {
      canvas.style.cursor = cursorForPoint(pt.x, pt.y);
      draw();
      return;
    }

    const moveX = prev ? pt.x - prev.x : 0;
    const moveY = prev ? pt.y - prev.y : 0;

    if (drag.mode === "wall") {
      const changed = applyEdge(nearestEdge(pt.x, pt.y, moveX, moveY), false, wallStyleForTool());
      if (changed) {
        if (!drag.changed) pushUndo();
        drag.changed = true;
        draw();
      }
      return;
    }

    if (drag.mode === "erase") {
      const changed = eraseAt(pt.x, pt.y, moveX, moveY);
      if (changed) {
        if (!drag.changed) pushUndo();
        drag.changed = true;
        draw();
      }
      return;
    }

    const obj = objects.find((o) => o.id === drag.id);
    if (!obj) return;

    if (drag.mode === "move" && hover) {
      const nextX = hover.x - drag.offsetX;
      const nextY = hover.y - drag.offsetY;
      const size = objSize(obj);
      if (cellsFree(nextX, nextY, size.w, size.h, obj.id)) {
        if (nextX !== obj.x || nextY !== obj.y) drag.changed = true;
        obj.x = nextX;
        obj.y = nextY;
        draw();
      }
      return;
    }

    if (drag.mode === "resize" && hover) {
      if (resizeFromHandle(obj, drag.handle, hover)) {
        drag.changed = true;
        draw();
      }
      return;
    }

    if (drag.mode === "place" && hover && drag.anchor && RESIZABLE.has(obj.type)) {
      const rect = rectFromCells(drag.anchor, hover);
      if (cellsFree(rect.x, rect.y, rect.w, rect.h, obj.id)) {
        obj.x = rect.x;
        obj.y = rect.y;
        obj.w = rect.w;
        obj.h = rect.h;
        drag.changed = true;
        draw();
      }
    }
  }

  function onPointerUp(ev) {
    if (drag?.mode === "place") {
      const obj = objects.find((o) => o.id === drag.id);
      if (obj) finalizePlaceSize(obj);
    }
    if (drag && !drag.changed && (drag.mode === "move" || drag.mode === "resize")) {
      undoStack.pop();
    }
    drag = null;
    if (ev?.pointerId != null) {
      try {
        canvas.releasePointerCapture(ev.pointerId);
      } catch {
        // キャプチャしていないときの例外は無視する
      }
    }
    lastPointer = null;
    draw();
  }

  function applyGridSize() {
    const nextCols = clampSize(colsEl?.value);
    const nextRows = clampSize(rowsEl?.value);
    if (colsEl) colsEl.value = String(nextCols);
    if (rowsEl) rowsEl.value = String(nextRows);
    if (nextCols === cols && nextRows === rows) return;
    const shrinking = nextCols < cols || nextRows < rows;
    if (shrinking) {
      const wouldClip = [...walls.keys()].some((key) => {
        const edge = parseWallKey(key);
        if (edge.kind === "h") return edge.x >= nextCols || edge.y > nextRows;
        return edge.x > nextCols || edge.y >= nextRows;
      }) || objects.some((o) => {
        const size = objSize(o);
        return o.x + size.w > nextCols || o.y + size.h > nextRows;
      });
      if (wouldClip && !confirm("マスを減らすと外側の壁や家具が消えます。よろしいですか？")) {
        if (colsEl) colsEl.value = String(cols);
        if (rowsEl) rowsEl.value = String(rows);
        return;
      }
    }
    pushUndo();
    cols = nextCols;
    rows = nextRows;
    clipToGrid();
    layoutCanvas();
    draw();
  }

  function clearMap() {
    if (walls.size === 0 && objects.length === 0) return;
    if (!confirm("壁と家具をすべて消します。よろしいですか？")) return;
    pushUndo();
    walls = new Map();
    objects = [];
    selectedId = null;
    syncTextField();
    draw();
  }

  function savePng() {
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = cols * EXPORT_CELL + EXPORT_PAD * 2;
    exportCanvas.height = rows * EXPORT_CELL + EXPORT_PAD * 2;
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) return;
    const prevSelected = selectedId;
    selectedId = null;
    paintScene(ctx, EXPORT_CELL, EXPORT_PAD, cols, rows, walls, objects, false);
    selectedId = prevSelected;
    ToolsCommon.downloadCanvasPng(exportCanvas, "map.png");
    Utils.showToast("マップ画像を保存しました", "success");
  }

  for (const btn of toolButtons) {
    btn.addEventListener("click", () => setTool(btn.dataset.tool));
  }
  rotateBtn?.addEventListener("click", rotateSelectedOrStamp);
  undoBtn?.addEventListener("click", undo);
  clearBtn?.addEventListener("click", clearMap);
  saveBtn?.addEventListener("click", savePng);
  colsEl?.addEventListener("change", applyGridSize);
  rowsEl?.addEventListener("change", applyGridSize);
  textInput?.addEventListener("input", () => {
    const obj = selectedObject();
    if (obj?.type === "text") {
      obj.text = String(textInput.value || "");
      draw();
    }
  });
  textInput?.addEventListener("focus", () => {
    if (selectedObject()?.type === "text") pushUndo();
  });

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", () => {
    if (!drag) {
      hover = null;
      lastPointer = null;
      draw();
    }
  });
  canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "z" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      undo();
    } else if (ev.key === "Escape") {
      selectedId = null;
      syncTextField();
      draw();
    }
  });

  window.addEventListener("resize", () => {
    layoutCanvas();
    draw();
  });

  setTool("wall");
  layoutCanvas();
  draw();
})();
