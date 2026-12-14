// Interactive, Osprey-Packages-styled typeDiagram SVG renderer.
// Pure DOM (zero innerHTML, zero inline styles) so strict CSP (style-src 'self') holds.

const SVG_NS = 'http://www.w3.org/2000/svg';
const BUILTINS = new Set([
  'int', 'float', 'string', 'bool', 'unit', 'never', 'any', 'void',
  'Int', 'Float', 'String', 'Bool', 'DateTime', 'Uuid', 'Unit',
  'List', 'Option', 'Result', 'Map', 'Set', 'Ptr', 'Channel', 'Fiber', 'Json', 'HttpResponse',
  'ArithFault', 'DeadlineExceeded',
]);

export function htmlEl(doc, tag, attrs = {}, children = []) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === 'className' || k === 'textContent' || k === 'href' || k === 'id' || k === 'type' || k === 'placeholder' || k === 'autocomplete' || k === 'htmlFor') el[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c !== null && c !== undefined) el.append(c);
  }
  return el;
}

function svgEl(doc, tag, attrs = {}, text = null) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  if (text !== null) el.textContent = text;
  return el;
}

export function shortTypeName(qualified) {
  const clean = String(qualified ?? '').trim();
  const idx = clean.lastIndexOf('::');
  return idx >= 0 ? clean.slice(idx + 2) : clean;
}

/**
 * Extract referenced user-defined type names and cardinalities from an Osprey type expression.
 * Examples:
 *   "OscMessage" -> [{ name: "OscMessage", qualified: "OscMessage", card: "1" }]
 *   "List<OscArgument>" -> [{ name: "OscArgument", qualified: "OscArgument", card: "*" }]
 *   "Option<registry::Manifest>" -> [{ name: "Manifest", qualified: "registry::Manifest", card: "?" }]
 *   "Result<osc::OscPacket, string>" -> [{ name: "OscPacket", qualified: "osc::OscPacket", card: "?" }]
 */
export function extractTypeRefs(rawType) {
  const text = String(rawType ?? '').trim();
  if (!text) return [];
  const refs = [];
  const seen = new Set();

  function walk(expr, card) {
    const s = expr.trim();
    if (!s) return;
    const generic = /^([A-Za-z_][A-Za-z0-9_:]*)\s*<([\s\S]+)>$/u.exec(s);
    if (generic) {
      const outer = shortTypeName(generic[1]);
      const innerParts = splitTopLevel(generic[2], ',');
      if (outer === 'List' || outer === 'Set') {
        for (const p of innerParts) walk(p, '*');
      } else if (outer === 'Map') {
        if (innerParts[0]) walk(innerParts[0], '1');
        if (innerParts[1]) walk(innerParts[1], '*');
      } else if (outer === 'Option') {
        for (const p of innerParts) walk(p, '?');
      } else if (outer === 'Result') {
        if (innerParts[0]) walk(innerParts[0], '?');
        if (innerParts[1]) walk(innerParts[1], '!');
      } else {
        addRef(generic[1], card);
        for (const p of innerParts) walk(p, '1');
      }
      return;
    }
    const fnMatch = /^fn\s*\(([^)]*)\)\s*->\s*([\s\S]+)$/u.exec(s);
    if (fnMatch) {
      for (const p of splitTopLevel(fnMatch[1], ',')) walk(p, '1');
      walk(fnMatch[2], '1');
      return;
    }
    const token = /^([A-Za-z_][A-Za-z0-9_:]*)$/u.exec(s);
    if (token) addRef(token[1], card);
  }

  function addRef(qualified, card) {
    const name = shortTypeName(qualified);
    if (!name || BUILTINS.has(name) || /^[a-z]$/u.test(name)) return;
    const key = `${name}:${card}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ name, qualified, card });
  }

  walk(text, '1');
  return refs;
}

function splitTopLevel(text, sep) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '<' || ch === '(' || ch === '{') depth++;
    else if (ch === '>' || ch === ')' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseFieldItem(text) {
  const colon = text.indexOf(':');
  if (colon <= 0) return null;
  const name = text.slice(0, colon).trim();
  const rawType = text.slice(colon + 1).trim();
  if (!name || !rawType) return null;
  return { name, rawType, refs: extractTypeRefs(rawType) };
}

/**
 * Parse a type declaration from a compiler-generated doc article element.
 * Returns null if the article is not a Type page.
 */
export function parseTypeFromArticle(articleRoot, slug = '') {
  if (!articleRoot) return null;
  const h1 = articleRoot.querySelector('h1');
  if (!h1) return null;
  const fullName = h1.textContent.trim();
  const sigCode = articleRoot.querySelector('.signature-panel code, pre code');
  const sigText = sigCode?.textContent?.trim() ?? '';
  const crumbKind = articleRoot.querySelector('.crumb .kind')?.textContent?.trim() ?? '';
  const isType = crumbKind === 'Type' || /^(?:export\s+)?type\s+/u.test(sigText);
  if (!isType) return null;

  const shortName = shortTypeName(fullName);
  const variants = [];
  const fields = [];
  let currentVariant = null;

  for (const child of articleRoot.children) {
    const tag = child.tagName;
    if (tag === 'H3') {
      currentVariant = { name: child.textContent.trim(), fields: [] };
      variants.push(currentVariant);
    } else if (tag === 'UL') {
      for (const li of child.querySelectorAll(':scope > li')) {
        const code = li.querySelector('code');
        const parsed = parseFieldItem((code ?? li).textContent.trim());
        if (!parsed) continue;
        if (currentVariant) currentVariant.fields.push(parsed);
        else fields.push(parsed);
      }
    }
  }

  // Single-variant record whose heading matches the type name (e.g. `OscMessage` under `osc::OscMessage`)
  // is a struct declaration rather than a multi-variant union.
  if (variants.length === 1 && variants[0].name === shortName) {
    return {
      fullName,
      shortName,
      slug,
      kind: 'struct',
      fields: variants[0].fields,
      variants: [],
      aliasTarget: null,
    };
  }
  if (variants.length > 0) {
    return { fullName, shortName, slug, kind: 'union', fields: [], variants, aliasTarget: null };
  }
  if (fields.length > 0) {
    return { fullName, shortName, slug, kind: 'struct', fields, variants: [], aliasTarget: null };
  }

  // Fallback: inspect inline `type Name = ...` signature for aliases or inline records/unions.
  const aliasMatch = /^(?:export\s+)?type\s+[A-Za-z0-9_:<> ,]+\s*=\s*([\s\S]+)$/u.exec(sigText);
  if (aliasMatch) {
    const rhs = aliasMatch[1].trim();
    if (rhs.startsWith('{') && rhs.endsWith('}')) {
      const parsedFields = splitTopLevel(rhs.slice(1, -1), ',').map(parseFieldItem).filter(Boolean);
      return { fullName, shortName, slug, kind: 'struct', fields: parsedFields, variants: [], aliasTarget: null };
    }
    return {
      fullName,
      shortName,
      slug,
      kind: 'alias',
      fields: [],
      variants: [],
      aliasTarget: { rawType: rhs, refs: extractTypeRefs(rhs) },
    };
  }

  return { fullName, shortName, slug, kind: 'struct', fields: [], variants: [], aliasTarget: null };
}

/**
 * Format parsed type declarations into canonical typeDiagram DSL source.
 */
export function formatTypeDiagramDsl(types) {
  const blocks = ['typeDiagram'];
  for (const t of types) {
    if (t.kind === 'union') {
      const lines = [`union ${t.shortName} {`];
      for (const v of t.variants) {
        if (v.fields.length === 0) {
          lines.push(`  ${v.name} {}`);
        } else {
          lines.push(`  ${v.name} {`);
          for (const f of v.fields) lines.push(`    ${f.name}: ${f.rawType}`);
          lines.push('  }');
        }
      }
      lines.push('}');
      blocks.push(lines.join('\n'));
    } else if (t.kind === 'alias' && t.aliasTarget) {
      blocks.push(`alias ${t.shortName} = ${t.aliasTarget.rawType}`);
    } else {
      const lines = [`type ${t.shortName} {`];
      for (const f of t.fields) lines.push(`  ${f.name}: ${f.rawType}`);
      lines.push('}');
      blocks.push(lines.join('\n'));
    }
  }
  return blocks.join('\n\n');
}

function collectNodeRefs(typeDecl) {
  const out = [];
  if (typeDecl.kind === 'union') {
    for (const v of typeDecl.variants) {
      for (const f of v.fields) {
        for (const r of f.refs) out.push({ ...r, field: `${v.name}.${f.name}` });
      }
    }
  } else if (typeDecl.kind === 'alias' && typeDecl.aliasTarget) {
    for (const r of typeDecl.aliasTarget.refs) out.push({ ...r, field: '=' });
  } else {
    for (const f of typeDecl.fields) {
      for (const r of f.refs) out.push({ ...r, field: f.name });
    }
  }
  return out;
}

function rowsOf(typeDecl) {
  const rows = [];
  if (typeDecl.kind === 'union') {
    for (const v of typeDecl.variants) {
      rows.push({ kind: 'variant', label: v.name, rawType: '', refs: [] });
      for (const f of v.fields) {
        rows.push({ kind: 'field', label: f.name, rawType: f.rawType, refs: f.refs, indent: true });
      }
    }
  } else if (typeDecl.kind === 'alias' && typeDecl.aliasTarget) {
    rows.push({ kind: 'field', label: '=', rawType: typeDecl.aliasTarget.rawType, refs: typeDecl.aliasTarget.refs });
  } else if (typeDecl.fields.length > 0) {
    for (const f of typeDecl.fields) {
      rows.push({ kind: 'field', label: f.name, rawType: f.rawType, refs: f.refs });
    }
  } else if (typeDecl.summary) {
    rows.push({ kind: 'summary', label: typeDecl.summary.slice(0, 38) + (typeDecl.summary.length > 38 ? '…' : ''), rawType: '', refs: [] });
  }
  return rows;
}

function cardDimensions(typeDecl) {
  const rows = rowsOf(typeDecl);
  const titleChars = typeDecl.shortName.length + typeDecl.kind.length + 5;
  const maxRowChars = rows.reduce((max, r) => {
    const len = r.label.length + (r.rawType ? r.rawType.length + 3 : 0) + (r.indent ? 2 : 0);
    return Math.max(max, len);
  }, 16);
  const width = Math.min(340, Math.max(196, Math.max(titleChars, maxRowChars) * 8.2 + 34));
  const headHeight = 36;
  const rowHeight = 22;
  const padBottom = rows.length ? 10 : 8;
  const height = headHeight + rows.length * rowHeight + padBottom;
  return { width, height, headHeight, rowHeight, rows };
}

function assignColumns(nodes, focusKey) {
  const byName = new Map(nodes.map(n => [n.shortName, n]));
  const depth = new Map();
  if (focusKey && byName.has(focusKey)) {
    const queue = [focusKey];
    depth.set(focusKey, 0);
    while (queue.length > 0) {
      const cur = queue.shift();
      const d = depth.get(cur);
      const decl = byName.get(cur);
      if (!decl) continue;
      for (const ref of collectNodeRefs(decl)) {
        if (byName.has(ref.name) && !depth.has(ref.name)) {
          depth.set(ref.name, Math.min(d + 1, 2));
          queue.push(ref.name);
        }
      }
    }
    for (const n of nodes) {
      if (!depth.has(n.shortName)) depth.set(n.shortName, 1);
    }
  } else {
    // Type map layout: pack into up to 3 balanced columns.
    const cols = nodes.length <= 2 ? nodes.length : nodes.length <= 6 ? 2 : 3;
    nodes.forEach((n, idx) => depth.set(n.shortName, idx % Math.max(1, cols)));
  }
  const columns = new Map();
  for (const n of nodes) {
    const col = depth.get(n.shortName) ?? 0;
    if (!columns.has(col)) columns.set(col, []);
    columns.get(col).push(n);
  }
  return [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
}

function layoutGraph(nodes, focusKey) {
  const columns = assignColumns(nodes, focusKey);
  const colGap = 76;
  const rowGap = 24;
  const marginX = 24;
  const marginY = 28;
  const placed = new Map();

  let x = marginX;
  let maxBottom = marginY + 80;
  for (const col of columns) {
    const dims = col.map(n => ({ node: n, ...cardDimensions(n) }));
    const colWidth = dims.reduce((m, d) => Math.max(m, d.width), 200);
    let y = marginY;
    for (const d of dims) {
      placed.set(d.node.shortName, { ...d, x, y });
      y += d.height + rowGap;
    }
    maxBottom = Math.max(maxBottom, y);
    x += colWidth + colGap;
  }

  const edges = [];
  const edgeKeys = new Set();
  for (const [sourceName, src] of placed) {
    src.rows.forEach((row, idx) => {
      for (const ref of row.refs) {
        const dst = placed.get(ref.name);
        if (!dst) continue;
        const key = `${sourceName}->${ref.name}:${ref.card}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push({
          from: src,
          to: dst,
          fromY: src.y + src.headHeight + idx * src.rowHeight + src.rowHeight / 2,
          card: ref.card,
          selfLoop: sourceName === ref.name,
        });
      }
    });
  }

  const totalWidth = Math.max(320, x - colGap + marginX + (edges.some(e => e.selfLoop) ? 44 : 0));
  const totalHeight = Math.max(140, maxBottom + 12);
  return { placed, edges, width: totalWidth, height: totalHeight };
}

export function stubTypeNode(fullName, shortName, slug = '', summary = 'Click to inspect type') {
  return { fullName, shortName, slug, kind: 'struct', fields: [], variants: [], aliasTarget: null, summary };
}

export function bindNavigate(anchor, href, onNavigate) {
  if (!onNavigate) return;
  anchor.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  });
}

export function collectTableTypes(article) {
  const found = [];
  const seen = new Set();
  for (const row of article.querySelectorAll('table tbody tr')) {
    const cells = row.querySelectorAll('td');
    if (cells.length < 2 || cells[1].textContent.trim() !== 'Type') continue;
    const link = cells[0].querySelector('a');
    if (!link) continue;
    const shortName = shortTypeName(link.textContent.trim());
    if (seen.has(shortName)) continue;
    seen.add(shortName);
    found.push({ shortName, href: link.getAttribute('href'), summary: cells[2]?.textContent?.trim() ?? '' });
  }
  return found;
}

export function mountTypeDiagram(doc, article, opts, beforeTable = false) {
  const diagram = renderTypeDiagram(doc, opts);
  if (!diagram) return null;
  if (beforeTable) {
    const firstTable = article.querySelector('table');
    if (firstTable) firstTable.insertAdjacentElement('beforebegin', diagram);
    else article.append(diagram);
  } else {
    const anchor = article.querySelector('.signature-panel') ?? article.querySelector('h1');
    anchor?.insertAdjacentElement('afterend', diagram);
  }
  return diagram;
}

function buildEdgePath(doc, edge) {
  const g = svgEl(doc, 'g', { class: 'prose-td-edge-group' });
  const sy = edge.fromY;
  const ty = (edge.selfLoop ? edge.from.y : edge.to.y) + 18;
  const rightward = edge.selfLoop || edge.to.x >= edge.from.x + edge.from.width;
  const sx = rightward ? edge.from.x + edge.from.width : edge.from.x;
  const tx = edge.selfLoop ? sx : (rightward ? edge.to.x : edge.to.x + edge.to.width);
  const ctrlX = edge.selfLoop ? sx + 38 : (sx + tx) / 2;
  const endOffset = edge.selfLoop || !rightward ? 2 : -2;
  const d = `M ${sx} ${sy} C ${ctrlX} ${sy}, ${ctrlX} ${ty}, ${tx + endOffset} ${ty}`;
  const labelX = edge.selfLoop ? ctrlX - 4 : ctrlX;
  const labelY = (sy + ty) / 2 - (edge.selfLoop ? 0 : 6);

  g.append(svgEl(doc, 'path', { d, class: 'prose-td-edge', 'marker-end': 'url(#prose-td-arrow)' }));
  if (edge.card) {
    g.append(svgEl(doc, 'rect', {
      x: labelX - 10, y: labelY - 9, width: 20, height: 16, rx: 4, class: 'prose-td-card-bg',
    }));
    g.append(svgEl(doc, 'text', {
      x: labelX, y: labelY + 3, 'text-anchor': 'middle', class: 'prose-td-card-text',
    }, edge.card));
  }
  return g;
}

function buildNodeCard(doc, item, isFocus, resolveHref, onNavigate) {
  const { node, x, y, width, height, headHeight, rowHeight, rows } = item;
  const href = resolveHref ? resolveHref(node) : null;
  const g = svgEl(doc, 'g', {
    class: isFocus ? 'prose-td-node prose-td-focus' : 'prose-td-node',
    'data-type-name': node.shortName,
  });

  // Card body rectangle
  g.append(svgEl(doc, 'rect', {
    x, y, width, height, rx: 10, class: 'prose-td-box',
  }));

  // Header band (clickable to navigate to this type)
  const headContainer = href
    ? svgEl(doc, 'a', { href, class: 'prose-td-link', 'aria-label': `Open type ${node.fullName}` })
    : svgEl(doc, 'g', {});
  if (href) bindNavigate(headContainer, href, onNavigate);

  headContainer.append(svgEl(doc, 'path', {
    d: `M ${x} ${y + headHeight} L ${x} ${y + 10} Q ${x} ${y} ${x + 10} ${y} L ${x + width - 10} ${y} Q ${x + width} ${y} ${x + width} ${y + 10} L ${x + width} ${y + headHeight} Z`,
    class: 'prose-td-head',
  }));
  headContainer.append(svgEl(doc, 'text', {
    x: x + 12, y: y + 23, class: 'prose-td-name',
  }, node.shortName));
  headContainer.append(svgEl(doc, 'text', {
    x: x + width - 12, y: y + 22, 'text-anchor': 'end', class: 'prose-td-kind',
  }, node.kind));
  g.append(headContainer);

  // Divider below header
  if (rows.length > 0) {
    g.append(svgEl(doc, 'line', {
      x1: x, y1: y + headHeight, x2: x + width, y2: y + headHeight, class: 'prose-td-sep',
    }));
  }

  // Rows (variants / fields)
  rows.forEach((row, idx) => {
    const ry = y + headHeight + idx * rowHeight + 16;
    if (row.kind === 'variant') {
      if (idx > 0) {
        g.append(svgEl(doc, 'line', {
          x1: x + 8, y1: y + headHeight + idx * rowHeight, x2: x + width - 8, y2: y + headHeight + idx * rowHeight,
          class: 'prose-td-row-sep',
        }));
      }
      g.append(svgEl(doc, 'text', {
        x: x + 12, y: ry, class: 'prose-td-variant',
      }, row.label));
    } else if (row.kind === 'summary') {
      g.append(svgEl(doc, 'text', {
        x: x + 12, y: ry, class: 'prose-td-summary',
      }, row.label));
    } else {
      const lx = x + (row.indent ? 22 : 12);
      g.append(svgEl(doc, 'text', { x: lx, y: ry, class: 'prose-td-field' }, row.label));
      const primaryRef = row.refs[0];
      const refHref = primaryRef && resolveHref ? resolveHref({ shortName: primaryRef.name, fullName: primaryRef.qualified }) : null;
      const typeNode = svgEl(doc, 'text', {
        x: x + width - 12, y: ry, 'text-anchor': 'end',
        class: refHref ? 'prose-td-type prose-td-ref' : 'prose-td-type',
      }, row.rawType);
      if (refHref) {
        const refLink = svgEl(doc, 'a', {
          href: refHref, class: 'prose-td-ref-link', 'aria-label': `Open type ${primaryRef.name}`,
        });
        bindNavigate(refLink, refHref, onNavigate);
        refLink.append(typeNode);
        g.append(refLink);
      } else {
        g.append(typeNode);
      }
    }
  });

  // If the entire card is a summary/overview card (no rows or overview map), make the whole body clickable too.
  if (href && rows.length <= 1 && rows[0]?.kind === 'summary') {
    const overlay = svgEl(doc, 'a', {
      href, class: 'prose-td-link prose-td-hit', 'aria-label': `Open type ${node.fullName}`,
    });
    bindNavigate(overlay, href, onNavigate);
    overlay.append(svgEl(doc, 'rect', {
      x, y: y + headHeight, width, height: height - headHeight, rx: 6, class: 'prose-td-hit-rect',
    }));
    g.append(overlay);
  }

  return g;
}

/**
 * Render an interactive Osprey-Packages-styled typeDiagram figure containing a clickable SVG
 * and a collapsible typeDiagram DSL source viewer.
 */
export function renderTypeDiagram(doc, {
  types,
  focusName = '',
  resolveHref = null,
  onNavigate = null,
  heading = 'Type diagram',
  includeSource = true,
}) {
  if (!types || types.length === 0) return null;
  const { placed, edges, width, height } = layoutGraph(types, focusName);

  const figure = htmlEl(doc, 'figure', { className: 'prose-td' }, [
    htmlEl(doc, 'figcaption', { className: 'prose-td-caption' }, [
      htmlEl(doc, 'strong', { textContent: heading }),
      htmlEl(doc, 'span', { textContent: 'Click any type to open its reference' }),
    ]),
  ]);
  const stage = htmlEl(doc, 'div', { className: 'prose-td-stage' });

  const svg = svgEl(doc, 'svg', {
    class: 'prose-td-svg',
    viewBox: `0 0 ${Math.ceil(width)} ${Math.ceil(height)}`,
    width: Math.ceil(width),
    height: Math.ceil(height),
    role: 'img',
    'aria-label': `${heading} for ${focusName || types.map(t => t.shortName).join(', ')}`,
  });
  svg.append(svgEl(doc, 'title', {}, `${heading}: ${types.map(t => t.shortName).join(', ')}`));

  const defs = svgEl(doc, 'defs');
  const marker = svgEl(doc, 'marker', {
    id: 'prose-td-arrow',
    viewBox: '0 0 10 10',
    refX: 9,
    refY: 5,
    markerWidth: 7,
    markerHeight: 7,
    orient: 'auto-start-reverse',
  });
  marker.append(svgEl(doc, 'path', { d: 'M 0 1.5 L 10 5 L 0 8.5 z', class: 'prose-td-arrow' }));
  defs.append(marker);
  svg.append(defs);

  const edgeLayer = svgEl(doc, 'g', { class: 'prose-td-edges' });
  for (const edge of edges) edgeLayer.append(buildEdgePath(doc, edge));
  svg.append(edgeLayer);

  const nodeLayer = svgEl(doc, 'g', { class: 'prose-td-nodes' });
  for (const [name, item] of placed) {
    nodeLayer.append(buildNodeCard(doc, item, name === focusName, resolveHref, onNavigate));
  }
  svg.append(nodeLayer);

  stage.append(svg);
  figure.append(stage);

  if (includeSource && types.some(t => t.fields.length > 0 || t.variants.length > 0 || t.aliasTarget)) {
    figure.append(htmlEl(doc, 'details', { className: 'prose-td-source' }, [
      htmlEl(doc, 'summary', { textContent: 'typeDiagram source' }),
      htmlEl(doc, 'pre', {}, [htmlEl(doc, 'code', { textContent: formatTypeDiagramDsl(types) })]),
    ]));
  }

  return figure;
}

/**
 * Progressive-enhancement hook for static docs pages (scripts/packages/registry-docs.mjs).
 * Inspects the current rendered `.prose-doc-article` and injects a clickable typeDiagram SVG
 * when viewing a Type page or a page listing documented Types.
 */
export function enhanceStaticDocPage(doc = document) {
  const article = doc.querySelector('.prose-doc-article');
  if (!article || article.querySelector('.prose-td')) return;

  const navLinks = [...doc.querySelectorAll('.prose-doc-menu a[data-slug]')];
  const typeIndex = new Map();
  for (const a of navLinks) {
    const group = a.closest('details.nav-group')?.querySelector('summary')?.textContent ?? '';
    if (!/Types/i.test(group)) continue;
    const title = a.getAttribute('title') || a.textContent.trim();
    const shortName = shortTypeName(title);
    const entry = { fullName: title, shortName, href: a.getAttribute('href'), slug: a.dataset.slug };
    typeIndex.set(shortName, entry);
    typeIndex.set(title, entry);
  }
  const resolveHref = ref => typeIndex.get(ref.fullName)?.href ?? typeIndex.get(ref.shortName)?.href ?? null;

  const parsed = parseTypeFromArticle(article);
  if (parsed) {
    const nodes = [parsed];
    const seen = new Set([parsed.shortName]);
    for (const ref of collectNodeRefs(parsed)) {
      if (seen.has(ref.name)) continue;
      const target = typeIndex.get(ref.qualified) ?? typeIndex.get(ref.name);
      if (!target) continue;
      seen.add(ref.name);
      nodes.push(stubTypeNode(target.fullName, target.shortName, target.slug));
    }
    mountTypeDiagram(doc, article, {
      types: nodes,
      focusName: parsed.shortName,
      resolveHref,
      heading: `${parsed.shortName} typeDiagram`,
    }, false);
    return;
  }

  // On overview / namespace / module pages with a Members table containing Types, render a clickable Type Map.
  const listedTypes = collectTableTypes(article).map(item => {
    typeIndex.set(item.shortName, { fullName: item.shortName, shortName: item.shortName, href: item.href });
    return stubTypeNode(item.shortName, item.shortName, '', item.summary);
  });
  if (listedTypes.length > 0) {
    mountTypeDiagram(doc, article, {
      types: listedTypes.slice(0, 18),
      resolveHref,
      heading: 'Types (typeDiagram)',
      includeSource: false,
    }, true);
  }
}

if (typeof document !== 'undefined' && document.querySelector?.('.prose-docs .prose-doc-article')) {
  enhanceStaticDocPage(document);
}
