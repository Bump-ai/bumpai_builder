(() => {
  if (window === window.parent || window.__bumpPreviewInteractions) return;
  window.__bumpPreviewInteractions = true;

  const modes = ["select", "text", "draw", "comment"];
  const ignored = "html,body,script,style,link,meta,iframe,option";
  const textControls = "input,textarea,select,[contenteditable]";
  const drawingColor = "#3575ff";
  let parentOrigin, connection, mode, overlay, root, hover, editor, selection = [], anchors = [], shortcuts = [];
  let textEdits = [];
  let textSaving = false;
  const renderedText = new Map();
  let strokes = [], redo = [], stroke, pointer, update, drawingGeneration = 0;
  let lastRoute = location.pathname + location.search + location.hash;
  let dark;
  let renderObserver;

  const emit = (type, data = {}) => {
    if (connection) window.parent.postMessage({ source: "bump-interactions", type, connection, ...data }, parentOrigin);
  };

  function initOverlay() {
    if (root) return;
    overlay = document.createElement("div");
    overlay.dataset.bumpPreviewUi = "";
    overlay.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    root = overlay.attachShadow({ mode: "closed" });
    const css = document.createElement("style");
    css.textContent = [
      ":host{color:#fff;font:11px/1.2 system-ui,sans-serif}",
      ".outline{box-sizing:border-box;position:absolute;border:1px solid #548aff;background:#548aff15}",
      ".selected{border-width:2px;background:#548aff22}",
      ".tag{position:absolute;left:-1px;top:0;transform:translateY(-100%);border-radius:3px 3px 0 0;background:#2361e9;color:white;padding:2px 5px;white-space:nowrap}",
      "svg{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}",
      "textarea{position:absolute;pointer-events:auto;box-sizing:border-box;outline:2px solid #548aff;resize:none;min-height:24px;margin:0;padding:0;border:0;border-radius:2px}",
    ].join("");
    root.append(css, document.createElement("div"));
    document.documentElement.append(overlay);
  }

  const describe = (el) => {
    const parts = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.id) {
        const id = "#" + CSS.escape(node.id);
        if (document.querySelectorAll(id).length === 1) { parts.unshift(id); break; }
      }
      const index = Array.from(node.parentElement?.children ?? []).indexOf(node) + 1;
      parts.unshift(CSS.escape(node.localName) + ":nth-child(" + index + ")");
    }
    const selector = parts[0]?.startsWith("#") ? parts.join(" > ") : ["body", ...parts].join(" > ");
    // React development stacks can identify the JSX authoring file. Static
    // previews and older React builds fall back to matching saved source.
    const files = new Set();
    for (const node of [el, el.parentElement, el.parentElement?.parentElement]) {
      if (!node) continue;
      const key = Object.keys(node).find((name) => name.startsWith("__reactFiber$"));
      let fiber = key && node[key];
      for (let depth = 0; fiber && depth < 6; depth++, fiber = fiber._debugOwner || fiber.return) {
        const hint = (fiber._debugSource?.fileName || "") + "\n" + (fiber._debugStack?.stack || "");
        for (const match of hint.matchAll(/(?:^|[/(\\])((?:src|app|pages|components)[/\\][\w./\\@()[\]-]{1,180}\.[jt]sx?)(?=[:?)\s]|$)/gm)) {
          files.add(match[1].replaceAll("\\", "/"));
        }
      }
    }
    return {
      selector: selector.slice(0, 1000),
      tag: el.localName.slice(0, 40),
      text: el.matches(textControls) ? "" : (el.innerText || el.getAttribute("aria-label") || el.getAttribute("alt") || "").trim().slice(0, 1500),
      files: [...files].slice(0, 10),
    };
  };

  function query(selector) {
    try { return selector ? document.querySelector(selector) : null; } catch { return null; }
  }

  function point(x, y) {
    return { x: x + window.scrollX, y: y + window.scrollY };
  }

  function pinPositions() {
    emit("pins", { positions: anchors.map(({ id, anchor }) => {
      const rect = query(anchor.selector)?.getBoundingClientRect();
      return {
        id,
        x: rect?.width ? rect.left + rect.width * anchor.rx : anchor.x - scrollX,
        y: rect?.height ? rect.top + rect.height * anchor.ry : anchor.y - scrollY,
        lost: Boolean(anchor.selector && !rect),
      };
    }) });
  }

  function outline(el, selected) {
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const box = document.createElement("div");
    box.className = selected ? "outline selected" : "outline";
    box.style.cssText = "left:" + rect.left + "px;top:" + rect.top + "px;width:" + rect.width + "px;height:" + rect.height + "px";
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = el.localName;
    if (rect.top < 20) tag.style.transform = "none";
    box.append(tag);
    return box;
  }

  function pathData(points) {
    return points.map((p, i) => (i ? "L " : "M ") + p.x + " " + p.y).join(" ");
  }

  function render() {
    update = undefined;
    const route = location.pathname + location.search + location.hash;
    if (lastRoute !== route) {
      lastRoute = route;
      clearEditor();
      textEdits = [];
      hover = null;
      selection = [];
      anchors = [];
      resetDrawing();
      emit("route");
    }
    const appearance = darkBackground();
    if (appearance !== dark) {
      dark = appearance;
      emit("appearance", { dark });
    }
    renderTextEdits();
    if (!root) return;
    const children = [];
    if (mode === "draw") {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const group = document.createElementNS(svg.namespaceURI, "g");
      group.setAttribute("transform", "translate(" + -scrollX + " " + -scrollY + ")");
      for (const points of [...strokes, ...(stroke ? [stroke] : [])]) {
        const path = document.createElementNS(svg.namespaceURI, "path");
        path.setAttribute("d", pathData(points.length === 1 ? [points[0], { x: points[0].x + 0.1, y: points[0].y }] : points));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", drawingColor);
        path.setAttribute("stroke-width", "3.5");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        group.append(path);
      }
      svg.append(group);
      children.push(svg);
    }
    if (["select", "text", "comment"].includes(mode)) {
      for (const selector of selection) children.push(outline(query(selector), true));
      children.push(outline(hover, false));
    }
    root.children[1].replaceChildren(...children.filter(Boolean));
    if (editor) positionEditor();
    if (anchors.length) pinPositions();
  }

  function schedule() {
    if (!update) update = requestAnimationFrame(render);
  }

  function darkBackground() {
    for (let el of document.elementsFromPoint(innerWidth / 2, Math.max(0, innerHeight - 28))) {
      if (el === overlay) continue;
      const rgb = getComputedStyle(el).backgroundColor.match(/^rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*([\d.]+))?\)$/);
      if (rgb && (rgb[4] === undefined || Number(rgb[4]) >= 0.55)) {
        return 0.2126 * Number(rgb[1]) + 0.7152 * Number(rgb[2]) + 0.0722 * Number(rgb[3]) < 128;
      }
    }
    return matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function targetAt(event) {
    const el = event.composedPath().find((node) => node instanceof Element);
    if (!el || el === overlay || el.matches(ignored)) return null;
    if (mode !== "text") return el;
    const text = el.closest("a,button,h1,h2,h3,h4,h5,h6,p,label,li,span,strong,em,div,small,figcaption,td,th");
    if (!text || text.closest(textControls) || !textNode(text)) return null;
    return text;
  }

  function textNode(element) {
    const nodes = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    return nodes.length === 1 ? nodes[0] : null;
  }

  function positionEditor() {
    if (!editor.node.isConnected) { clearEditor(); return; }
    const range = document.createRange();
    range.selectNodeContents(editor.node);
    const rect = range.getBoundingClientRect();
    const { input } = editor;
    input.style.left = Math.max(0, rect.left) + "px";
    input.style.top = Math.max(0, rect.top) + "px";
    input.style.width = Math.min(innerWidth - Math.max(0, rect.left), Math.max(100, rect.width + 12)) + "px";
    input.style.height = Math.max(rect.height, input.scrollHeight) + "px";
  }

  function clearEditor(cancel = false) {
    const current = editor;
    if (!current) return;
    if (cancel) sendDraft(current.initial);
    editor = null;
    current.input.remove();
    schedule();
  }

  function sendDraft(value = editor?.input.value) {
    if (editor) emit("text-draft", { draft: { element: editor.description, before: editor.before, after: value } });
  }

  function renderTextEdits() {
    const selectors = new Set(textEdits.map(edit => edit.element.selector));
    for (const [selector, item] of renderedText) {
      if (selectors.has(selector)) continue;
      if (item.node.isConnected && item.node.textContent === item.value) item.node.textContent = item.original;
      renderedText.delete(selector);
    }
    for (const edit of textEdits) {
      const selector = edit.element.selector;
      if (editor?.description.selector === selector) continue;
      const current = renderedText.get(selector);
      const el = query(selector);
      const node = current?.node.parentElement === el ? current.node : el && textNode(el);
      if (!node) continue;
      const text = node.textContent;
      const original = node === current?.node && text === current.value ? current.original : text;
      if (original.trim() !== edit.before) continue;
      const value = original.replace(edit.before, () => edit.after);
      if (text !== value) node.textContent = value;
      renderedText.set(selector, { node, value, original });
    }
  }

  function startEditor(element) {
    const description = describe(element);
    const rendered = renderedText.get(description.selector);
    const existing = textEdits.find(edit => edit.element.selector === description.selector);
    const node = rendered?.node.parentElement === element ? rendered.node : textNode(element);
    if (!node) return;
    clearEditor();
    initOverlay();
    const input = document.createElement("textarea");
    input.maxLength = 1500;
    input.setAttribute("aria-label", "Edit preview text");
    const style = getComputedStyle(element);
    for (const key of ["font", "color", "letterSpacing", "lineHeight", "textAlign", "direction"]) input.style[key] = style[key];
    input.style.background = getComputedStyle(document.body).backgroundColor;
    if (input.style.background === "rgba(0, 0, 0, 0)") input.style.background = matchMedia("(prefers-color-scheme: dark)").matches ? "#1e1e1e" : "#fff";
    input.value = existing?.after ?? node.textContent.trim();
    editor = { element, node, input, description, before: existing?.before ?? input.value, initial: input.value };
    root.append(input);
    positionEditor();
    input.addEventListener("input", () => { positionEditor(); sendDraft(); });
    input.addEventListener("blur", () => { if (editor?.input === input) clearEditor(); });
    input.focus({ preventScroll: true });
    input.select();
    sendDraft();
  }

  function resetDrawing() {
    drawingGeneration++;
    strokes = [];
    redo = [];
    stroke = undefined;
    pointer = undefined;
  }

  function tidyStroke(points) {
    if (points.length < 5) return points;
    const first = points[0], last = points.at(-1);
    const dx = last.x - first.x, dy = last.y - first.y;
    const distance = Math.hypot(dx, dy);
    if (distance >= 25 && points.every(p => Math.abs(dx * (p.y - first.y) - dy * (p.x - first.x)) / distance < Math.max(3, distance * 0.045))) return [first, last];

    const tipIndex = points.reduce((best, p, i) => Math.hypot(p.x - first.x, p.y - first.y) >
      Math.hypot(points[best].x - first.x, points[best].y - first.y) ? i : best, 0);
    const tip = points[tipIndex];
    const shaft = Math.hypot(tip.x - first.x, tip.y - first.y);
    if (shaft >= 35 && tipIndex >= 3 && tipIndex <= points.length - 3) {
      const ux = (tip.x - first.x) / shaft, uy = (tip.y - first.y) / shaft;
      const tail = Math.hypot(last.x - tip.x, last.y - tip.y);
      const back = (tip.x - last.x) * ux + (tip.y - last.y) * uy;
      const side = Math.abs((last.x - tip.x) * uy - (last.y - tip.y) * ux);
      const straight = points.slice(0, tipIndex).every(p =>
        Math.abs((p.x - first.x) * uy - (p.y - first.y) * ux) < Math.max(4, shaft * 0.055));
      if (straight && tail >= 9 && tail < shaft * 0.45 && back > 0.4 * tail && side > 0.25 * tail) {
        return [first, tip, { x: tip.x - ux * back + uy * side, y: tip.y - uy * back - ux * side },
          tip, { x: tip.x - ux * back - uy * side, y: tip.y - uy * back + ux * side }];
      }
    }

    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const rx = (right - left) / 2, ry = (bottom - top) / 2;
    if (Math.min(rx, ry) < 14 || distance > Math.min(rx, ry) * 0.65) return points;
    const nearEdge = p => Math.min(p.x - left, right - p.x, p.y - top, bottom - p.y) < Math.max(3, Math.min(rx, ry) * 0.17);
    const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    if (points.filter(nearEdge).length / points.length > 0.88 &&
      corners.every(corner => points.some(p => Math.hypot(p.x - corner.x, p.y - corner.y) < Math.max(5, Math.min(rx, ry) * 0.3)))) return [...corners, corners[0]];

    const cx = left + rx, cy = top + ry;
    const radii = points.map(p => Math.hypot((p.x - cx) / rx, (p.y - cy) / ry));
    if (radii.filter(radius => Math.abs(radius - 1) < 0.18).length / radii.length < 0.86) return points;
    return Array.from({ length: 65 }, (_, i) => {
      const angle = i * Math.PI / 32;
      return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
    });
  }

  function drawInk(context, marks, left, top) {
    context.strokeStyle = drawingColor;
    context.lineWidth = 3.5;
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const points of marks) {
      context.beginPath();
      context.moveTo(points[0].x - left, points[0].y - top);
      for (const p of points.slice(1)) context.lineTo(p.x - left, p.y - top);
      if (points.length === 1) context.lineTo(points[0].x - left + 0.1, points[0].y - top);
      context.stroke();
    }
  }

  // Rasterize a bounded clone of the visible page. Only inline images and
  // same-origin image bytes are included, and editable fields are excluded.
  async function capture(marks = []) {
    const width = innerWidth, height = innerHeight, left = scrollX, top = scrollY;
    const scale = Math.min(1, 950 / Math.max(width, height));
    const canvas = document.createElement("canvas");
    const rasterWidth = Math.max(1, Math.round(width * scale));
    canvas.width = rasterWidth;
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    const box = document.createElement("div");
    box.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
    box.style.cssText = "position:relative;overflow:hidden;width:" + width + "px;height:" + height + "px";
    const properties = ["background-color", "color", "display", "font-family", "font-size", "font-style", "font-weight", "line-height", "letter-spacing", "text-align", "text-transform", "white-space", "border", "border-radius", "padding", "object-fit", "object-position", "align-items", "justify-content", "overflow-wrap", "text-decoration", "opacity"];
    const images = [];
    let count = 0;
    const svgNamespace = "http://www.w3.org/2000/svg";
    const svgTags = new Set(["svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse", "line", "polyline",
      "polygon", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "text", "tspan"]);
    const svgAttributes = new Set(["id", "viewBox", "preserveAspectRatio", "x", "y", "x1", "x2", "y1", "y2", "dx", "dy",
      "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr", "width", "height", "d", "points", "transform", "fill", "fill-rule",
      "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap",
      "stroke-linejoin", "opacity", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform", "spreadMethod",
      "clip-path", "mask", "text-anchor", "dominant-baseline", "font-family", "font-size", "font-weight"]);
    function copySvg(source) {
      if (count >= 650 || source.namespaceURI !== svgNamespace || !svgTags.has(source.localName)) return null;
      count++;
      const copy = document.createElementNS(svgNamespace, source.localName);
      for (const { localName, value } of source.attributes) {
        if (localName === "href" && /^#[\w:.-]+$/.test(value)) copy.setAttribute("href", value);
        if (!svgAttributes.has(localName) || value.length > 12_000) continue;
        if (!/url\(/i.test(value) || /^url\(\s*#[\w:.-]+\s*\)$/.test(value)) copy.setAttribute(localName, value);
      }
      const style = getComputedStyle(source);
      for (const property of ["fill", "stroke", "stroke-width", "stroke-opacity", "fill-opacity", "stop-color", "stop-opacity"]) {
        const value = style.getPropertyValue(property);
        if (value && !/url\(/i.test(value)) copy.style.setProperty(property, value);
      }
      for (const child of source.childNodes) {
        if (child.nodeType === Node.TEXT_NODE && (source.localName === "text" || source.localName === "tspan")) {
          copy.append(child.textContent.slice(0, 1500));
        } else if (child instanceof SVGElement) {
          const nested = copySvg(child);
          if (nested) copy.append(nested);
        }
      }
      return copy;
    }
    function clone(el, into, parentLeft, parentTop) {
      if (count >= 650 || el === overlay || el.matches(ignored.replace("html,body,", "") + ",input,textarea,select,[contenteditable],canvas,video")) return;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility === "hidden" || rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) return;
      if (style.display === "contents") {
        for (const child of el.children) clone(child, into, parentLeft, parentTop);
        return;
      }
      count++;
      const isImage = el instanceof HTMLImageElement;
      const isSvg = el instanceof SVGSVGElement;
      const copy = isSvg ? copySvg(el) : document.createElement(isImage ? "img" : "div");
      if (!copy) return;
      for (const property of properties) copy.style.setProperty(property, style.getPropertyValue(property));
      if (!style.backgroundImage.includes("url(")) copy.style.backgroundImage = style.backgroundImage;
      Object.assign(copy.style, { position: "absolute", boxSizing: "border-box", width: rect.width + "px", height: rect.height + "px", top: rect.top - parentTop + "px", left: rect.left - parentLeft + "px" });
      if (isImage && images.length < 24) {
        images.push((async () => {
          try {
            const url = new URL(el.currentSrc, location.href);
            if (/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(url.href) && url.href.length < 500_000) copy.src = url.href;
            else if (url.origin === location.origin && url.pathname !== location.pathname) {
              const response = await fetch(url.href, { signal: AbortSignal.timeout(1500) });
              if (!response.ok || !/^image\/(?:png|jpeg|webp|gif|avif)$/i.test(response.headers.get("Content-Type") || "")) return;
              const blob = await response.blob();
              if (blob.size > 350_000) return;
              copy.src = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
              });
            }
          } catch { /* The reference still includes page text and marks. */ }
        })());
      }
      into.append(copy);
      if (isSvg) return;
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) copy.append(child.textContent.slice(0, 1500));
        else if (child instanceof HTMLElement || child instanceof SVGSVGElement) clone(child, copy, rect.left + el.clientLeft, rect.top + el.clientTop);
      }
    }
    const pageBackground = getComputedStyle(document.body).backgroundColor;
    box.style.backgroundColor = pageBackground === "rgba(0, 0, 0, 0)" ? getComputedStyle(document.documentElement).backgroundColor : pageBackground;
    for (const child of document.body.children) clone(child, box, 0, 0);
    await Promise.all(images);
    try {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"><foreignObject width="100%" height="100%">' + new XMLSerializer().serializeToString(box) + "</foreignObject></svg>";
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await image.decode();
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0);
      drawInk(context, marks, left, top);
      const result = canvas.toDataURL("image/jpeg", 0.72);
      return result.length <= 480_000 ? result : canvas.toDataURL("image/jpeg", 0.48);
    } catch {
      if (!marks.length) return null;
      canvas.width = rasterWidth; // Discard a potentially tainted raster.
      context.scale(scale, scale);
      drawInk(context, marks, left, top);
      return canvas.toDataURL("image/png");
    }
  }

  function reportDrawing() {
    const generation = ++drawingGeneration;
    if (!strokes.length) {
      emit("drawing", { count: 0, redo: redo.length, image: null });
      return;
    }
    const marks = strokes.slice();
    const rect = {
      left: Math.min(...marks.map(points => Math.min(...points.map(p => p.x)))),
      top: Math.min(...marks.map(points => Math.min(...points.map(p => p.y)))),
      right: Math.max(...marks.map(points => Math.max(...points.map(p => p.x)))),
      bottom: Math.max(...marks.map(points => Math.max(...points.map(p => p.y)))),
    };
    overlay.style.pointerEvents = "none";
    const targets = [...new Set(marks.flatMap(points => points.filter((_, i) => i % 12 === 0).map(p => {
      const el = document.elementFromPoint(p.x - scrollX, p.y - scrollY);
      return el && !el.matches(ignored) ? el : null;
    })))].filter(Boolean).slice(0, 8).map(describe);
    overlay.style.pointerEvents = mode === "draw" ? "auto" : "none";
    emit("drawing", { count: strokes.length, redo: redo.length, image: null, pending: true, rect, targets });
    void capture(marks).catch(() => null).then(image => {
      if (generation === drawingGeneration) emit("drawing", { count: strokes.length, redo: redo.length, image, rect, targets });
    });
  }

  function acknowledgeRenderedPreview(origin) {
    renderObserver?.disconnect();
    const body = document.body;
    if (!body) return;
    const report = () => {
      // Saved HTML can load before the app mounts. Wait for rendered content,
      // including media or controls on pages that have no visible text.
      if (!body.innerText?.trim() &&
          !Array.from(body.querySelectorAll("img, svg, canvas, video, iframe, input, select, textarea, button"))
            .some(element => element.getClientRects().length && getComputedStyle(element).visibility === "visible")) return false;
      renderObserver?.disconnect();
      window.parent.postMessage({ source: "bump-preview", type: "bump:preview-rendered" }, origin);
      return true;
    };
    if (report()) return;
    renderObserver = new MutationObserver(report);
    renderObserver.observe(body, { childList: true, characterData: true, subtree: true, attributes: true });
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window.parent || data?.source !== "bump-builder") return;
    if (parentOrigin && event.origin !== parentOrigin) return;
    if (data.type === "bump:preview-request-rendered") {
      acknowledgeRenderedPreview(event.origin);
      return;
    }
    if (data.type !== "bump:interactions" || typeof data.connection !== "string") return;
    if (data.action === "connect") {
      parentOrigin = event.origin;
      connection = data.connection;
      dark = darkBackground();
      emit("ready", { dark });
      return;
    }
    if (data.connection !== connection) return;
    if (data.action === "mode") {
      shortcuts = Array.isArray(data.shortcuts) ? data.shortcuts : [];
      const next = modes.includes(data.mode) ? data.mode : null;
      if (next !== mode) {
        hover = null;
        clearEditor();
        if (mode === "draw") resetDrawing();
        mode = next;
      }
      if (mode) initOverlay();
      if (overlay) {
        overlay.style.pointerEvents = mode === "draw" ? "auto" : "none";
        overlay.style.touchAction = mode === "draw" ? "none" : "auto";
        overlay.style.cursor = mode === "draw" ? "crosshair" : "auto";
      }
    } else if (data.action === "selection") {
      selection = Array.isArray(data.selectors) ? data.selectors.slice(0, 12) : [];
    } else if (data.action === "text-edits") {
      textEdits = Array.isArray(data.edits) ? data.edits.slice(0, 10).filter(edit =>
        typeof edit?.element?.selector === "string" && typeof edit.before === "string" && typeof edit.after === "string") : [];
    } else if (data.action === "accept-text") {
      const accepted = new Set(Array.isArray(data.selectors) ? data.selectors.slice(0, 10) : []);
      renderTextEdits();
      textEdits = textEdits.filter(edit => !accepted.has(edit.element.selector));
      for (const selector of accepted) renderedText.delete(selector);
    } else if (data.action === "pins") {
      anchors = Array.isArray(data.anchors) ? data.anchors.slice(0, 100) : [];
      if (anchors.length) initOverlay();
    } else if (data.action === "reveal-pin") {
      const item = anchors.find(anchor => anchor.id === data.id);
      if (item) {
        const el = query(item.anchor.selector);
        if (el) el.scrollIntoView({ block: "center" });
        else scrollTo(item.anchor.x - innerWidth / 2, item.anchor.y - innerHeight / 2);
      }
    } else if (data.action === "text-saving") {
      textSaving = data.saving === true;
      if (textSaving) clearEditor();
    } else if (data.action === "cancel-text") {
      clearEditor();
    } else if (data.action === "draw" && mode === "draw") {
      if (data.command === "undo" && strokes.length) redo.push(strokes.pop());
      if (data.command === "redo" && redo.length) strokes.push(redo.pop());
      if (data.command === "clear") resetDrawing();
      reportDrawing();
    }
    schedule();
  });

  function suppress(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  let selectPress;
  window.addEventListener("pointerdown", (event) => {
    if (!mode || event.button !== 0 || (event.target === overlay && mode !== "draw")) return;
    suppress(event);
    if (mode === "select") {
      selectPress = { id: event.pointerId, element: targetAt(event), x: event.clientX, y: event.clientY,
        add: event.ctrlKey || event.metaKey || event.shiftKey };
      return;
    }
    if (mode !== "draw" || pointer != null || strokes.length >= 60) return;
    pointer = event.pointerId;
    stroke = [point(event.clientX, event.clientY)];
    event.target.setPointerCapture?.(pointer);
    schedule();
  }, true);

  window.addEventListener("pointermove", (event) => {
    if (!mode) return;
    if (mode === "draw" && pointer === event.pointerId && stroke) {
      suppress(event);
      if (stroke.length < 800) stroke.push(point(event.clientX, event.clientY));
    } else {
      hover = targetAt(event);
    }
    schedule();
  }, true);

  function endStroke(event) {
    if (pointer !== event.pointerId || !stroke) return;
    suppress(event);
    if (event.type === "pointerup") {
      stroke.push(point(event.clientX, event.clientY));
      strokes.push(tidyStroke(stroke));
      redo = [];
      reportDrawing();
    }
    stroke = undefined;
    pointer = undefined;
    schedule();
  }
  window.addEventListener("pointerup", endStroke, true);
  window.addEventListener("pointercancel", endStroke, true);
  window.addEventListener("pointerup", event => {
    const press = selectPress;
    if (press?.id !== event.pointerId) return;
    selectPress = undefined;
    if (mode !== "select" || !press.element || press.element !== targetAt(event) ||
      Math.hypot(press.x - event.clientX, press.y - event.clientY) > 8) return;
    suppress(event);
    emit("select", { element: describe(press.element), add: press.add });
  }, true);
  window.addEventListener("pointercancel", event => {
    if (selectPress?.id === event.pointerId) selectPress = undefined;
  }, true);

  window.addEventListener("click", (event) => {
    if (!mode || (event.target === overlay && mode !== "draw")) return;
    suppress(event);
    const el = targetAt(event);
    if (mode === "select" && el && event.detail === 0) emit("select", { element: describe(el), add: event.ctrlKey || event.metaKey || event.shiftKey });
    if (mode === "text" && el && !textSaving && editor?.element !== el) startEditor(el);
    if (mode === "comment") {
      const rect = el?.getBoundingClientRect();
      const id = crypto.randomUUID();
      const anchor = {
        ...point(event.clientX, event.clientY),
        selector: el ? describe(el).selector : "",
        rx: rect?.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0,
        ry: rect?.height ? Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) : 0,
      };
      emit("comment", { id, anchor, x: event.clientX, y: event.clientY });
      void capture().catch(() => null).then(image => emit("comment-image", { id, image }));
    }
  }, true);
  window.addEventListener("keydown", (event) => {
    if (shortcuts.length && !event.altKey && !event.ctrlKey && !event.metaKey && !event.repeat && event.target !== overlay &&
      !(event.target instanceof Element && event.target.closest(textControls))) {
      const tool = { s: "select", t: "text", d: "draw", c: "comment" }[event.key.toLowerCase()];
      if (shortcuts.includes(tool)) {
        suppress(event);
        emit("shortcut", { mode: tool });
        return;
      }
    }
    if (!mode) return;
    if (event.key === "Escape") {
      suppress(event);
      if (textSaving) return;
      if (editor) clearEditor(true);
      else emit("exit");
    } else if (editor && event.key === "Enter" && !event.shiftKey) {
      suppress(event);
      clearEditor();
    } else if (mode === "draw" && (event.ctrlKey || event.metaKey) && ["y", "z"].includes(event.key.toLowerCase())) {
      suppress(event);
      emit("draw-key", { command: event.key.toLowerCase() === "y" || event.shiftKey ? "redo" : "undo" });
    }
  }, true);
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  window.addEventListener("hashchange", schedule);
  window.addEventListener("popstate", schedule);
  document.documentElement.addEventListener("pointerleave", () => { hover = null; schedule(); });
  new MutationObserver(records => {
    if (records.some(record => record.target !== overlay && ![...record.addedNodes].includes(overlay))) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
})();

