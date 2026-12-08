"use strict";

/**
 * ステージ内フローティングパネルの位置とドラッグ（Issue #55）。
 * チャットと掲示ウィンドウが同じ掴み処理を使う。チャットのドラッグ処理は変えない。
 */
(function (global) {
  const STAGE_FLOAT_MARGIN = 12;
  const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, label";

  const CHAT_LAYOUT_KEY = "fctzs_session_room_chat_layout_v1";
  const CHAT_WIDTH_MIN = 320;
  const CHAT_WIDTH_MAX = 560;
  const CHAT_HEIGHT_RATIO_MIN = 0.4;
  const CHAT_HEIGHT_RATIO_MAX = 1;
  const CHAT_DEFAULT_WIDTH = 360;
  const CHAT_DEFAULT_HEIGHT_RATIO = 0.78;

  function clampRange(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  /**
   * パネル全体がステージ内に収まるよう x/y を制限する。
   * パネルがステージより大きい軸は 0（左上）に寄せ、画面外へ見失わせない。
   */
  function clampStageFloatPosition(position, stage) {
    const width = Math.max(0, Number(position?.width) || 0);
    const height = Math.max(0, Number(position?.height) || 0);
    const stageW = Math.max(0, Number(stage?.width) || 0);
    const stageH = Math.max(0, Number(stage?.height) || 0);
    let x = Number(position?.x);
    let y = Number(position?.y);
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    if (stageW <= 0 || stageH <= 0) return { x: 0, y: 0 };
    if (width >= stageW) x = 0;
    else x = Math.min(stageW - width, Math.max(0, x));
    if (height >= stageH) y = 0;
    else y = Math.min(stageH - height, Math.max(0, y));
    return { x, y };
  }

  /** 旧 side 用。left は左上、それ以外は右上。収まりきらないときはクランプする。 */
  function stageFloatCorner(side, stage, panel, margin = STAGE_FLOAT_MARGIN) {
    const inset = Math.max(0, Number(margin) || 0);
    const width = Math.max(0, Number(panel?.width) || 0);
    const height = Math.max(0, Number(panel?.height) || 0);
    const stageW = Math.max(0, Number(stage?.width) || 0);
    const x = side === "left" ? inset : stageW - width - inset;
    return clampStageFloatPosition({ x, y: inset, width, height }, stage);
  }

  /**
   * ポインター位置からステージ相対の x/y を求める。
   * offset はパネル左上から掴んだ点までの距離。
   */
  function stageFloatPositionFromPointer(pointer) {
    const x = Number(pointer?.clientX) - Number(pointer?.offsetX) - Number(pointer?.stageLeft);
    const y = Number(pointer?.clientY) - Number(pointer?.offsetY) - Number(pointer?.stageTop);
    return clampStageFloatPosition(
      {
        x,
        y,
        width: pointer?.panelWidth,
        height: pointer?.panelHeight
      },
      { width: pointer?.stageWidth, height: pointer?.stageHeight }
    );
  }

  function isStageFloatInteractiveTarget(target) {
    const el = target && target.nodeType === 3 ? target.parentElement : target;
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(el.closest(INTERACTIVE_SELECTOR));
  }

  function emptyChatLayout() {
    return {
      x: null,
      y: null,
      width: CHAT_DEFAULT_WIDTH,
      heightRatio: CHAT_DEFAULT_HEIGHT_RATIO,
      minimized: false,
      anchor: "right"
    };
  }

  function parseChatFloatLayout(parsed) {
    const width = clampRange(parsed?.width, CHAT_WIDTH_MIN, CHAT_WIDTH_MAX, CHAT_DEFAULT_WIDTH);
    const heightRatio = clampRange(
      parsed?.heightRatio,
      CHAT_HEIGHT_RATIO_MIN,
      CHAT_HEIGHT_RATIO_MAX,
      CHAT_DEFAULT_HEIGHT_RATIO
    );
    const minimized = Boolean(parsed?.minimized);
    const x = Number(parsed?.x);
    const y = Number(parsed?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y, width, heightRatio, minimized, anchor: null };
    }
    return {
      x: null,
      y: null,
      width,
      heightRatio,
      minimized,
      anchor: parsed?.side === "left" ? "left" : "right"
    };
  }

  function loadChatFloatLayout(storage) {
    try {
      if (!storage || typeof storage.getItem !== "function") return emptyChatLayout();
      const raw = storage.getItem(CHAT_LAYOUT_KEY);
      if (raw == null || raw === "") return emptyChatLayout();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyChatLayout();
      return parseChatFloatLayout(parsed);
    } catch (_) {
      return emptyChatLayout();
    }
  }

  /**
   * null / undefined は座標ではない。Number(null) は 0 になるため、
   * 変換の前に弾き、その軸は保存しない。0 は有効な座標として残す。
   */
  function storedCoordinate(value) {
    if (value == null) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function saveChatFloatLayout(storage, layout) {
    try {
      if (!storage || typeof storage.setItem !== "function") return;
      const fields = parseChatFloatLayout(layout || {});
      const payload = {
        width: fields.width,
        heightRatio: fields.heightRatio,
        minimized: fields.minimized
      };
      const x = storedCoordinate(layout?.x);
      const y = storedCoordinate(layout?.y);
      if (x != null) payload.x = x;
      if (y != null) payload.y = y;
      const existing = readStoredLayoutObject(storage);
      if (existing.board && typeof existing.board === "object" && !Array.isArray(existing.board)) {
        payload.board = existing.board;
      }
      storage.setItem(CHAT_LAYOUT_KEY, JSON.stringify(payload));
    } catch (_) { /* 容量超過などは無視 */ }
  }

  const BOARD_WIDTH_MIN = 260;
  const BOARD_WIDTH_MAX = 720;
  const BOARD_HEIGHT_RATIO_MIN = 0.35;
  const BOARD_HEIGHT_RATIO_MAX = 0.95;
  const BOARD_DEFAULT_WIDTH = 320;
  const BOARD_DEFAULT_HEIGHT_RATIO = 0.62;

  function readStoredLayoutObject(storage) {
    try {
      if (!storage || typeof storage.getItem !== "function") return {};
      const raw = storage.getItem(CHAT_LAYOUT_KEY);
      if (raw == null || raw === "") return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed;
    } catch (_) {
      return {};
    }
  }

  function emptyBoardLayout() {
    return {
      x: null,
      y: null,
      width: BOARD_DEFAULT_WIDTH,
      heightRatio: BOARD_DEFAULT_HEIGHT_RATIO,
      open: false,
      anchor: "left"
    };
  }

  function parseBoardFloatLayout(parsed) {
    const width = clampRange(
      parsed?.width,
      BOARD_WIDTH_MIN,
      BOARD_WIDTH_MAX,
      BOARD_DEFAULT_WIDTH
    );
    const heightRatio = clampRange(
      parsed?.heightRatio,
      BOARD_HEIGHT_RATIO_MIN,
      BOARD_HEIGHT_RATIO_MAX,
      BOARD_DEFAULT_HEIGHT_RATIO
    );
    const open = Boolean(parsed?.open);
    const x = Number(parsed?.x);
    const y = Number(parsed?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y, width, heightRatio, open, anchor: null };
    }
    return {
      x: null,
      y: null,
      width,
      heightRatio,
      open,
      anchor: "left"
    };
  }

  /** チャットと同じ localStorage オブジェクトの board 欄。全卓共通。初期は閉・左上。 */
  function loadBoardFloatLayout(storage) {
    try {
      const parsed = readStoredLayoutObject(storage);
      if (!parsed.board || typeof parsed.board !== "object" || Array.isArray(parsed.board)) {
        return emptyBoardLayout();
      }
      return parseBoardFloatLayout(parsed.board);
    } catch (_) {
      return emptyBoardLayout();
    }
  }

  function saveBoardFloatLayout(storage, layout) {
    try {
      if (!storage || typeof storage.setItem !== "function") return;
      const existing = readStoredLayoutObject(storage);
      const fields = parseBoardFloatLayout(layout || {});
      const board = {
        width: fields.width,
        heightRatio: fields.heightRatio,
        open: Boolean(layout?.open)
      };
      const x = storedCoordinate(layout?.x);
      const y = storedCoordinate(layout?.y);
      if (x != null) board.x = x;
      if (y != null) board.y = y;
      existing.board = board;
      storage.setItem(CHAT_LAYOUT_KEY, JSON.stringify(existing));
    } catch (_) { /* 容量超過などは無視 */ }
  }

  /**
   * 保存値をステージサイズに合わせて確定する。
   * x/y が無い（旧 side 含む）ときはその側の上端コーナー。
   * panelSize は枠線を含む表示サイズ。未指定なら layout.width と高さ 0。
   */
  function resolveChatFloatPosition(layout, stage, panelSize) {
    const measuredW = Number(panelSize?.width);
    const measuredH = Number(panelSize?.height);
    const width = Number.isFinite(measuredW) && measuredW > 0
      ? measuredW
      : Math.max(0, Number(layout?.width) || 0);
    const height = Number.isFinite(measuredH) && measuredH > 0 ? measuredH : 0;
    const stageBox = {
      width: Math.max(0, Number(stage?.width) || 0),
      height: Math.max(0, Number(stage?.height) || 0)
    };
    if (stageBox.width <= 0 || stageBox.height <= 0) return { x: 0, y: 0 };
    if (Number.isFinite(layout?.x) && Number.isFinite(layout?.y)) {
      return clampStageFloatPosition(
        { x: layout.x, y: layout.y, width, height },
        stageBox
      );
    }
    const side = layout?.anchor === "left" ? "left" : "right";
    return stageFloatCorner(side, stageBox, { width, height });
  }

  /**
   * ヘッダー掴みのドラッグ。ボタン等の操作子では開始しない。
   * マウスとタッチは pointer イベントに寄せる。
   * onPosition({ x, y }) は移動中、onEnd は離したとき。
   */
  function bindStageFloatDrag(options) {
    const panel = options?.panel;
    const handle = options?.handle;
    const getStage = options?.getStage;
    const isEnabled = typeof options?.isEnabled === "function" ? options.isEnabled : () => true;
    const onPosition = options?.onPosition;
    const onStart = options?.onStart;
    const onEnd = options?.onEnd;
    if (!panel || !handle || typeof getStage !== "function" || typeof onPosition !== "function") {
      return function noop() {};
    }

    let drag = null;

    function markDragging(active) {
      panel.classList.toggle("is-dragging", active);
      if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.classList.toggle("is-stage-float-dragging", active);
      }
    }

    function pointerDown(event) {
      if (!event || event.isPrimary === false) return;
      if (event.button != null && event.button !== 0) return;
      if (!isEnabled()) return;
      if (isStageFloatInteractiveTarget(event.target)) return;
      const stage = getStage();
      if (!stage || typeof stage.getBoundingClientRect !== "function") return;
      if (stage.clientWidth <= 0 || stage.clientHeight <= 0) return;
      const panelRect = panel.getBoundingClientRect();
      drag = {
        pointerId: event.pointerId,
        offsetX: event.clientX - panelRect.left,
        offsetY: event.clientY - panelRect.top
      };
      markDragging(true);
      if (typeof handle.setPointerCapture === "function") {
        try { handle.setPointerCapture(event.pointerId); } catch (_) { /* 取得できない環境は window 側で追う */ }
      }
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof onStart === "function") onStart();
    }

    function pointerMove(event) {
      if (!drag || !event || event.pointerId !== drag.pointerId) return;
      if (!isEnabled()) {
        pointerEnd(event);
        return;
      }
      const stage = getStage();
      if (!stage || typeof stage.getBoundingClientRect !== "function") {
        pointerEnd(event);
        return;
      }
      const stageRect = stage.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const next = stageFloatPositionFromPointer({
        clientX: event.clientX,
        clientY: event.clientY,
        offsetX: drag.offsetX,
        offsetY: drag.offsetY,
        stageLeft: stageRect.left,
        stageTop: stageRect.top,
        stageWidth: stage.clientWidth,
        stageHeight: stage.clientHeight,
        panelWidth: panelRect.width,
        panelHeight: panelRect.height
      });
      onPosition(next, event);
    }

    function pointerEnd(event) {
      if (!drag) return;
      if (event && event.pointerId != null && event.pointerId !== drag.pointerId) return;
      drag = null;
      markDragging(false);
      if (typeof onEnd === "function") onEnd();
    }

    handle.addEventListener("pointerdown", pointerDown);
    window.addEventListener("pointermove", pointerMove);
    window.addEventListener("pointerup", pointerEnd);
    window.addEventListener("pointercancel", pointerEnd);

    return function unbindStageFloatDrag() {
      handle.removeEventListener("pointerdown", pointerDown);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerEnd);
      window.removeEventListener("pointercancel", pointerEnd);
      drag = null;
      markDragging(false);
    };
  }

  const api = Object.freeze({
    STAGE_FLOAT_MARGIN,
    CHAT_LAYOUT_KEY,
    CHAT_WIDTH_MIN,
    CHAT_WIDTH_MAX,
    CHAT_HEIGHT_RATIO_MIN,
    CHAT_HEIGHT_RATIO_MAX,
    clampStageFloatPosition,
    stageFloatCorner,
    stageFloatPositionFromPointer,
    isStageFloatInteractiveTarget,
    loadChatFloatLayout,
    saveChatFloatLayout,
    resolveChatFloatPosition,
    loadBoardFloatLayout,
    saveBoardFloatLayout,
    bindStageFloatDrag
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.StageFloat = api;
})(typeof window !== "undefined" ? window : globalThis);
