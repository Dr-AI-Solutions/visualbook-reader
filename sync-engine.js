/**
 * VisualBook Reader — Core Synchronization & EPUB3 Client-Side Engine
 * -------------------------------------------------------------------
 * - Descompresión EPUB3 100% client-side con JSZip
 * - Resolución de rutas relativas dentro del ZIP -> Blob URLs
 * - Observador de lectura con IntersectionObserver
 * - Cálculo matemático de zoom/pan para coordenadas normalizadas [ymin, xmin, ymax, xmax] (0-1000)
 * - Bloqueo manual (Pin / Candado) y resaltado interactivo de palabras clave
 * - Sincronización en tiempo real con presenter.html vía Presentation API + BroadcastChannel
 */

export const SYNC_CHANNEL_NAME = 'visualbook_sync';

/* ============================================================================
 * Utilidades puras compartidas entre index.html y presenter.html
 * ========================================================================== */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Calcula las dimensiones exactas (W x H) que debe tener el marco de la imagen
 * dentro del escenario (stage) manteniendo su proporción natural.
 */
export function computeMediaFrameSize(naturalW, naturalH, stageW, stageH, padding = 40) {
  if (!naturalW || !naturalH || !stageW || !stageH) {
    return { width: 0, height: 0 };
  }
  const availW = Math.max(120, stageW - padding);
  const availH = Math.max(120, stageH - padding);
  const imgRatio = naturalW / naturalH;
  const stageRatio = availW / availH;

  if (imgRatio > stageRatio) {
    return {
      width: Math.round(availW),
      height: Math.round(availW / imgRatio)
    };
  }
  return {
    width: Math.round(availH * imgRatio),
    height: Math.round(availH)
  };
}

/**
 * Convierte coordenadas normalizadas [ymin, xmin, ymax, xmax] (escala 0-1000)
 * en parámetros precisos de translate(tx, ty) y scale(s) para centrar y ampliar
 * la región activa en el Atril Visual.
 */
export function computeBoxTransform({
  box,
  frameW,
  frameH,
  stageW,
  stageH,
  manualZoomFactor = 1,
  panOffsetX = 0,
  panOffsetY = 0,
  suggestedZoom = null
}) {
  if (!frameW || !frameH || !stageW || !stageH) {
    return { scale: 1, tx: 0, ty: 0, css: 'translate(0px, 0px) scale(1)' };
  }

  let ymin = 0;
  let xmin = 0;
  let ymax = 1000;
  let xmax = 1000;

  if (Array.isArray(box) && box.length === 4) {
    ymin = clamp(Number(box[0]) || 0, 0, 1000);
    xmin = clamp(Number(box[1]) || 0, 0, 1000);
    ymax = clamp(Number(box[2]) || 1000, 0, 1000);
    xmax = clamp(Number(box[3]) || 1000, 0, 1000);
    if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
    if (xmin > xmax) [xmin, xmax] = [xmax, xmin];
  }

  const cx = (xmin + xmax) / 2000;
  const cy = (ymin + ymax) / 2000;
  const bw = Math.max(0.06, (xmax - xmin) / 1000);
  const bh = Math.max(0.06, (ymax - ymin) / 1000);

  let baseScale = 1.0;
  const isFullOverview = bw > 0.76 && bh > 0.76;

  if (!isFullOverview) {
    const scaleToFitBoxX = (stageW * 0.76) / (bw * frameW);
    const scaleToFitBoxY = (stageH * 0.76) / (bh * frameH);
    const geometricFit = Math.min(scaleToFitBoxX, scaleToFitBoxY);

    if (typeof suggestedZoom === 'number' && suggestedZoom >= 1.0) {
      // Combina el zoom sugerido por el autor/IA con el encuadre geométrico seguro
      baseScale = clamp(Math.min(geometricFit, Math.max(suggestedZoom, 1.2)), 1.05, 3.6);
    } else {
      baseScale = clamp(geometricFit, 1.1, 3.6);
    }
  }

  const scale = clamp(baseScale * manualZoomFactor, 0.6, 5.5);

  // Con transform-origin: center center, el punto (cx, cy) se desplaza (cx - 0.5)*W*s desde el centro
  let tx = (0.5 - cx) * frameW * scale;
  let ty = (0.5 - cy) * frameH * scale;

  // Limitar suavemente el desplazamiento automático cuando la imagen ampliada llena el escenario
  const overflowX = Math.max(0, (frameW * scale - stageW) / 2 + 28);
  const overflowY = Math.max(0, (frameH * scale - stageH) / 2 + 28);

  if (frameW * scale <= stageW * 0.98) {
    tx = 0;
  } else {
    tx = clamp(tx, -overflowX, overflowX);
  }

  if (frameH * scale <= stageH * 0.98) {
    ty = 0;
  } else {
    ty = clamp(ty, -overflowY, overflowY);
  }

  const finalTx = tx + panOffsetX;
  const finalTy = ty + panOffsetY;

  return {
    scale,
    tx: finalTx,
    ty: finalTy,
    css: `translate(${finalTx.toFixed(2)}px, ${finalTy.toFixed(2)}px) scale(${scale.toFixed(4)})`
  };
}

/**
 * Aplica posicionamiento porcentual al div .bbox-overlay dentro de .lectern-media-frame.
 */
export function applyBoundingBoxOverlay(overlayEl, labelEl, box, keyword, showBox) {
  if (!overlayEl) return;

  if (!showBox || !Array.isArray(box) || box.length !== 4) {
    overlayEl.hidden = true;
    return;
  }

  let [ymin, xmin, ymax, xmax] = box.map((v) => clamp(Number(v) || 0, 0, 1000));
  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

  overlayEl.style.top = `${(ymin / 10).toFixed(2)}%`;
  overlayEl.style.left = `${(xmin / 10).toFixed(2)}%`;
  overlayEl.style.width = `${Math.max(1, (xmax - xmin) / 10).toFixed(2)}%`;
  overlayEl.style.height = `${Math.max(1, (ymax - ymin) / 10).toFixed(2)}%`;
  overlayEl.hidden = false;

  if (labelEl) {
    if (keyword) {
      labelEl.textContent = keyword;
      labelEl.hidden = false;
    } else {
      labelEl.hidden = true;
    }
  }
}

/* ============================================================================
 * Utilidades de rutas ZIP y MIME para EPUB3
 * ========================================================================== */

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp'
};

function guessMimeType(path, fallback = 'application/octet-stream') {
  const clean = (path || '').split('?')[0].split('#')[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot !== -1) {
    const ext = clean.slice(dot + 1);
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return fallback;
}

function normalizeZipPath(rawPath) {
  if (!rawPath) return '';
  let decoded = rawPath.split('#')[0].split('?')[0].replace(/\\/g, '/');
  try {
    decoded = decodeURIComponent(decoded);
  } catch (_) {
    // Mantener cadena original si hay secuencias % inválidas
  }
  const parts = [];
  for (const seg of decoded.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function getDirName(zipPath) {
  const idx = zipPath.lastIndexOf('/');
  return idx === -1 ? '' : zipPath.slice(0, idx + 1);
}

function resolveRelativeZipPath(baseFilePath, refPath) {
  if (!refPath) return '';
  const trimmed = refPath.trim();
  if (/^(https?:|data:|blob:|mailto:|#)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) {
    return normalizeZipPath(trimmed.slice(1));
  }
  const baseDir = getDirName(normalizeZipPath(baseFilePath));
  return normalizeZipPath(baseDir + trimmed);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* ============================================================================
 * Generador de Modo Demostración (Fisiología Renal, 100% Offline)
 * ========================================================================== */

function buildDemoNephronSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 720" width="1000" height="720">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="52%" stop-color="#f1f5f9"/>
      <stop offset="100%" stop-color="#e2e8f0"/>
    </linearGradient>
    <marker id="arrowBlue" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#0284c7"/>
    </marker>
    <marker id="arrowRed" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626"/>
    </marker>
  </defs>
  <rect width="1000" height="720" fill="url(#bgGrad)"/>
  <line x1="20" y1="365" x2="980" y2="365" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="10 8"/>
  <text x="36" y="348" font-family="sans-serif" font-size="16" font-weight="700" fill="#64748b">CORTEZA RENAL</text>
  <text x="36" y="392" font-family="sans-serif" font-size="16" font-weight="700" fill="#64748b">MÉDULA RENAL</text>

  <!-- Título del diagrama -->
  <text x="500" y="44" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="700" fill="#0f172a">
    Esquema Funcional de la Nefrona y Filtración Glomerular
  </text>

  <!-- 1. Corpúsculo Renal (Glomérulo + Cápsula de Bowman) -->
  <g id="corpusculo">
    <path d="M 65 185 L 155 185" stroke="#dc2626" stroke-width="14" stroke-linecap="round" marker-end="url(#arrowRed)"/>
    <text x="55" y="160" font-family="sans-serif" font-size="14" font-weight="700" fill="#b91c1c">Arteriola aferente</text>

    <path d="M 225 145 C 145 115, 105 185, 130 250 C 155 315, 250 325, 295 270" fill="#fef3c7" stroke="#d97706" stroke-width="7"/>
    <!-- Ovillo capilar glomerular -->
    <path d="M 165 190 C 185 155, 235 160, 230 198 C 225 235, 170 245, 175 205 C 180 175, 245 180, 248 218 C 250 245, 200 265, 185 238" fill="none" stroke="#ef4444" stroke-width="9" stroke-linecap="round"/>
    <path d="M 235 235 L 305 280" stroke="#ef4444" stroke-width="10" stroke-linecap="round"/>
    <text x="195" y="114" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700" fill="#92400e">Cápsula de Bowman</text>
    <text x="208" y="218" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#7f1d1d">Glomérulo</text>
    <rect x="82" y="292" width="160" height="32" rx="8" fill="#ffffff" stroke="#f59e0b" stroke-width="2"/>
    <text x="162" y="313" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#b45309">Filtración (~55 mmHg)</text>
  </g>

  <!-- 2. Túbulo Contorneado Proximal (TCP) -->
  <g id="tcp">
    <path d="M 295 268 C 345 210, 395 150, 445 195 C 495 240, 530 145, 585 185 C 625 215, 590 275, 520 285 C 460 295, 425 315, 420 365"
          fill="none" stroke="#0284c7" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M 295 268 C 345 210, 395 150, 445 195 C 495 240, 530 145, 585 185 C 625 215, 590 275, 520 285 C 460 295, 425 315, 420 365"
          fill="none" stroke="#bae6fd" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="355" y="108" width="265" height="44" rx="10" fill="#e0f2fe" stroke="#0284c7" stroke-width="2"/>
    <text x="487" y="128" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#0369a1">Túbulo Contorneado Proximal</text>
    <text x="487" y="145" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#0c4a6e">Reabsorbe 65% H₂O, Na⁺ y glucosa</text>
  </g>

  <!-- 3. Asa de Henle -->
  <g id="asa_henle">
    <!-- Rama descendente -->
    <path d="M 420 365 L 420 605 C 420 658, 565 658, 565 605 L 565 445"
          fill="none" stroke="#059669" stroke-width="16" stroke-linecap="round"/>
    <!-- Rama ascendente gruesa -->
    <path d="M 565 455 L 565 280 C 565 240, 625 200, 685 215"
          fill="none" stroke="#10b981" stroke-width="24" stroke-linecap="round"/>
    <path d="M 565 455 L 565 280 C 565 240, 625 200, 685 215"
          fill="none" stroke="#a7f3d0" stroke-width="10" stroke-linecap="round"/>

    <!-- Anotaciones contracorriente -->
    <path d="M 385 455 L 335 455" stroke="#0284c7" stroke-width="3" marker-end="url(#arrowBlue)"/>
    <text x="325" y="460" text-anchor="end" font-family="sans-serif" font-size="14" font-weight="700" fill="#0369a1">Salida H₂O</text>

    <path d="M 590 420 L 645 420" stroke="#059669" stroke-width="3"/>
    <text x="652" y="425" font-family="sans-serif" font-size="14" font-weight="700" fill="#047857">Transporte activo NaCl</text>

    <rect x="355" y="655" width="275" height="36" rx="9" fill="#ecfdf5" stroke="#059669" stroke-width="2"/>
    <text x="492" y="678" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#065f46">Asa de Henle · Contracorriente</text>
  </g>

  <!-- 4. Túbulo Distal y Conducto Colector -->
  <g id="colector">
    <path d="M 685 215 C 725 180, 775 235, 815 200 C 850 170, 865 215, 865 265 L 865 660"
          fill="none" stroke="#7c3aed" stroke-width="26" stroke-linecap="round"/>
    <path d="M 685 215 C 725 180, 775 235, 815 200 C 850 170, 865 215, 865 265 L 865 660"
          fill="none" stroke="#ddd6fe" stroke-width="12" stroke-linecap="round"/>

    <!-- Ramificaciones colectoras -->
    <path d="M 800 350 L 860 368" stroke="#7c3aed" stroke-width="12" stroke-linecap="round"/>
    <path d="M 805 495 L 860 512" stroke="#7c3aed" stroke-width="12" stroke-linecap="round"/>

    <rect x="690" y="112" width="245" height="44" rx="10" fill="#f5f3ff" stroke="#7c3aed" stroke-width="2"/>
    <text x="812" y="132" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#5b21b6">TCD y Conducto Colector</text>
    <text x="812" y="149" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#4c1d95">Regulación por Aldosterona y ADH</text>

    <text x="865" y="690" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#5b21b6">Hacia cáliz renal (Orina)</text>
  </g>
</svg>`;
}

function createDemoBookData() {
  const svgMarkup = buildDemoNephronSvg();
  const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml' });
  const blobUrl = URL.createObjectURL(svgBlob);

  const syncData = {
    schema_version: '1.0',
    model: 'demo-visual-sync',
    figures: {
      fig_001: {
        src: 'demo/nefrona.svg',
        alt: 'Esquema anatómico funcional de la nefrona y la filtración glomerular',
        caption: 'Figura 1. Estructura funcional de la nefrona: corpúsculo renal, túbulo proximal, asa de Henle, túbulo distal y conducto colector.'
      }
    },
    anchors: [
      {
        paragraph_id: 'p_001',
        figure_id: 'fig_001',
        keyword: 'nefrona',
        bounding_box: [80, 40, 965, 950],
        zoom_level: 1.0,
        reasoning: 'Vista panorámica de la nefrona completa desde el corpúsculo renal hasta el conducto colector.'
      },
      {
        paragraph_id: 'p_002',
        figure_id: 'fig_001',
        keyword: 'filtración glomerular',
        bounding_box: [130, 45, 470, 320],
        zoom_level: 2.1,
        reasoning: 'Encuadra el corpúsculo renal: arteriola aferente, glomérulo y cápsula de Bowman (~55 mmHg).'
      },
      {
        paragraph_id: 'p_003',
        figure_id: 'fig_001',
        keyword: 'túbulo contorneado proximal',
        bounding_box: [130, 310, 520, 645],
        zoom_level: 2.0,
        reasoning: 'Focaliza el túbulo contorneado proximal (azul) donde se reabsorbe el 65 % del agua, sodio y glucosa.'
      },
      {
        paragraph_id: 'p_004',
        figure_id: 'fig_001',
        keyword: 'asa de Henle',
        bounding_box: [320, 220, 965, 790],
        zoom_level: 1.45,
        reasoning: 'Abarca el asa de Henle medular, la salida de agua descendente y el transporte activo de NaCl.'
      },
      {
        paragraph_id: 'p_005',
        figure_id: 'fig_001',
        keyword: 'conducto colector',
        bounding_box: [135, 675, 970, 955],
        zoom_level: 1.55,
        reasoning: 'Enfoca el túbulo distal y el conducto colector regulados por aldosterona y ADH.'
      }
    ]
  };

  const chapterHtml = `
    <section>
      <h1>Fisiología Renal: La Nefrona y la Filtración Glomerular</h1>
      <figure id="fig_nefrona">
        <img src="${blobUrl}" alt="Esquema anatómico funcional de la nefrona" data-fig-id="fig_001" />
        <figcaption>Figura 1. Nefrona y filtración glomerular (Modo Demostración interactiva).</figcaption>
      </figure>
      <p id="p_001" data-fig="fig_001" data-box="[80,40,965,950]">
        La nefrona constituye la unidad estructural y funcional básica del riñón humano, encargada de filtrar el plasma sanguíneo y regular el equilibrio hidroelectrolítico mediante procesos secuenciales de filtración, reabsorción y secreción.
      </p>
      <p id="p_002" data-fig="fig_001" data-box="[130,45,470,320]">
        La filtración glomerular ocurre en el corpúsculo renal, donde la sangre ingresa por la arteriola aferente hacia el ovillo capilar del glomérulo. Gracias a una presión hidrostática cercana a 55 mmHg, el plasma atraviesa la barrera de filtración hacia la cápsula de Bowman.
      </p>
      <p id="p_003" data-fig="fig_001" data-box="[130,310,520,645]">
        El ultrafiltrado avanza luego al túbulo contorneado proximal (TCP), segmento responsable de reabsorber aproximadamente el 65 % del agua y del sodio filtrados, así como la práctica totalidad de la glucosa y aminoácidos.
      </p>
      <p id="p_004" data-fig="fig_001" data-box="[320,220,965,790]">
        Posteriormente, el líquido tubular desciende hacia el asa de Henle, cuyo mecanismo multiplicador por contracorriente genera un gradiente osmótico medular esencial: la rama descendente es permeable al agua, mientras la rama ascendente transporta activamente NaCl.
      </p>
      <p id="p_005" data-fig="fig_001" data-box="[135,675,970,955]">
        Finalmente, el túbulo contorneado distal y el conducto colector realizan el ajuste fino del volumen y la osmolaridad urinaria bajo el control hormonal de la aldosterona y la hormona antidiurética (ADH).
      </p>
      <p style="color:#64748b; font-size:0.9rem;">
        Sugerencia: haz scroll despacio por cada párrafo para ver la transición suave en el Atril Visual, o haz clic sobre cualquier término subrayado (como <em>filtración glomerular</em> o <em>asa de Henle</em>) para activar el candado manual.
      </p>
    </section>
  `;

  let cachedDemoDataUrl = null;
  return {
    title: 'Fisiología Renal (Demo Visual-Sync)',
    mode: 'demo',
    blobUrlsToRevoke: [blobUrl],
    figures: {
      fig_001: {
        id: 'fig_001',
        blobUrl,
        blob: svgBlob,
        async getDataUrl() {
          if (!cachedDemoDataUrl) {
            cachedDemoDataUrl = await blobToDataUrl(svgBlob);
          }
          return cachedDemoDataUrl;
        },
        alt: syncData.figures.fig_001.alt,
        caption: syncData.figures.fig_001.caption
      }
    },
    syncData,
    chapters: [
      {
        id: 'ch_demo_1',
        title: 'Capítulo 1: La Nefrona y Filtración Glomerular',
        html: chapterHtml
      }
    ]
  };
}

/* ============================================================================
 * Parser EPUB3 Client-Side (JSZip + DOMParser)
 * ========================================================================== */

async function parseEpubFile(file) {
  if (typeof window.JSZip !== 'function') {
    throw new Error('JSZip no está disponible. Verifica la conexión o el caché offline.');
  }

  const buffer = await file.arrayBuffer();
  const zip = await window.JSZip.loadAsync(buffer);

  // Índice normalizado y case-insensitive de entradas del ZIP
  const entriesByPath = new Map();
  const entriesLower = new Map();
  zip.forEach((relativePath, entry) => {
    if (!entry.dir) {
      const norm = normalizeZipPath(relativePath);
      entriesByPath.set(norm, entry);
      entriesLower.set(norm.toLowerCase(), entry);
    }
  });

  const getEntry = (path) => {
    const norm = normalizeZipPath(path);
    return entriesByPath.get(norm) || entriesLower.get(norm.toLowerCase()) || null;
  };

  // 1. Localizar rootfile (.opf) desde META-INF/container.xml
  let opfPath = '';
  const containerEntry = getEntry('META-INF/container.xml');
  if (containerEntry) {
    const containerXml = await containerEntry.async('text');
    const doc = new DOMParser().parseFromString(containerXml, 'application/xml');
    const rootfile = doc.querySelector('rootfile');
    if (rootfile) {
      opfPath = normalizeZipPath(rootfile.getAttribute('full-path') || '');
    }
  }

  if (!opfPath || !getEntry(opfPath)) {
    for (const p of entriesByPath.keys()) {
      if (p.toLowerCase().endsWith('.opf')) {
        opfPath = p;
        break;
      }
    }
  }

  if (!opfPath || !getEntry(opfPath)) {
    throw new Error('Archivo EPUB inválido: no se encontró el paquete OPF.');
  }

  const opfDir = getDirName(opfPath);
  const opfText = await getEntry(opfPath).async('text');
  const opfDoc = new DOMParser().parseFromString(opfText, 'application/xml');

  const titleEl = opfDoc.querySelector('metadata title, metadata dc\\:title, title');
  const bookTitle = (titleEl?.textContent || file.name.replace(/\.epub$/i, '')).trim();

  // Manifest items
  const manifestById = new Map();
  const manifestByHref = new Map();
  opfDoc.querySelectorAll('manifest > item').forEach((item) => {
    const id = item.getAttribute('id') || '';
    const href = item.getAttribute('href') || '';
    const mediaType = item.getAttribute('media-type') || '';
    const properties = item.getAttribute('properties') || '';
    const fullPath = resolveRelativeZipPath(opfPath, href);
    const info = { id, href, fullPath, mediaType, properties };
    if (id) manifestById.set(id, info);
    if (fullPath) manifestByHref.set(fullPath, info);
  });

  // 2. Intentar extraer títulos del TOC (EPUB3 nav o EPUB2 ncx)
  const tocTitlesByPath = new Map();
  const navItem = Array.from(manifestById.values()).find((it) =>
    it.properties.split(/\s+/).includes('nav')
  );
  if (navItem && getEntry(navItem.fullPath)) {
    const navText = await getEntry(navItem.fullPath).async('text');
    const navDoc = new DOMParser().parseFromString(navText, 'text/html');
    navDoc.querySelectorAll('nav a[href]').forEach((a) => {
      const target = resolveRelativeZipPath(navItem.fullPath, a.getAttribute('href'));
      const label = (a.textContent || '').trim();
      if (target && label && !tocTitlesByPath.has(target)) {
        tocTitlesByPath.set(target, label);
      }
    });
  }

  // 3. Convertir todas las imágenes del ZIP a Blob URLs (y guardar Blobs para DataURL lazy)
  const blobUrlsToRevoke = [];
  const imageAssetsByPath = new Map(); // zipPath -> { blobUrl, blob, getDataUrl }

  const getImageAsset = async (zipPath, mimeHint = '') => {
    const norm = normalizeZipPath(zipPath);
    if (imageAssetsByPath.has(norm)) return imageAssetsByPath.get(norm);

    const entry = getEntry(norm);
    if (!entry) return null;

    const rawBytes = await entry.async('uint8array');
    const mime = mimeHint || manifestByHref.get(norm)?.mediaType || guessMimeType(norm);
    const blob = new Blob([rawBytes], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    blobUrlsToRevoke.push(blobUrl);

    let cachedDataUrl = null;
    const asset = {
      zipPath: norm,
      blobUrl,
      blob,
      async getDataUrl() {
        if (!cachedDataUrl) {
          cachedDataUrl = await blobToDataUrl(blob);
        }
        return cachedDataUrl;
      }
    };
    imageAssetsByPath.set(norm, asset);
    return asset;
  };

  // Pre-cargar imágenes declaradas en el manifest o por extensión
  for (const [zipPath] of entriesByPath) {
    if (/\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(zipPath)) {
      await getImageAsset(zipPath);
    }
  }

  // 4. Buscar visual-sync.json dentro del EPUB
  let syncData = null;
  let syncJsonPath = null;
  const candidateSyncPaths = [
    `${opfDir}visual-sync.json`,
    'visual-sync.json'
  ];
  for (const cand of candidateSyncPaths) {
    if (getEntry(cand)) {
      syncJsonPath = cand;
      break;
    }
  }
  if (!syncJsonPath) {
    for (const p of entriesByPath.keys()) {
      if (p.toLowerCase().endsWith('/visual-sync.json') || p.toLowerCase() === 'visual-sync.json') {
        syncJsonPath = p;
        break;
      }
    }
  }

  if (syncJsonPath) {
    try {
      const rawSync = await getEntry(syncJsonPath).async('text');
      syncData = JSON.parse(rawSync);
    } catch (err) {
      console.warn('Error al parsear visual-sync.json:', err);
    }
  }

  // Resolver mapa de figuras desde visual-sync.json
  const figures = {};
  if (syncData && syncData.figures) {
    const syncBase = getDirName(syncJsonPath) ? syncJsonPath : opfPath;
    for (const [figId, figMeta] of Object.entries(syncData.figures)) {
      const candidates = [];
      if (figMeta.resolved_path) {
        candidates.push(resolveRelativeZipPath(opfPath, figMeta.resolved_path));
        candidates.push(resolveRelativeZipPath(syncBase, figMeta.resolved_path));
        candidates.push(normalizeZipPath(figMeta.resolved_path));
      }
      if (figMeta.src) {
        if (figMeta.context_file) {
          candidates.push(resolveRelativeZipPath(figMeta.context_file, figMeta.src));
        }
        candidates.push(resolveRelativeZipPath(opfPath, figMeta.src));
        candidates.push(normalizeZipPath(figMeta.src));
      }

      let matchedAsset = null;
      for (const cand of candidates) {
        if (cand && imageAssetsByPath.has(cand)) {
          matchedAsset = imageAssetsByPath.get(cand);
          break;
        }
      }

      // Búsqueda por sufijo si las rutas diferían en prefijo
      if (!matchedAsset && (figMeta.resolved_path || figMeta.src)) {
        const needle = normalizeZipPath(figMeta.resolved_path || figMeta.src).toLowerCase();
        for (const [p, asset] of imageAssetsByPath.entries()) {
          if (p.toLowerCase().endsWith(needle)) {
            matchedAsset = asset;
            break;
          }
        }
      }

      if (matchedAsset) {
        figures[figId] = {
          id: figId,
          blobUrl: matchedAsset.blobUrl,
          getDataUrl: matchedAsset.getDataUrl,
          alt: figMeta.alt || '',
          caption: figMeta.caption || figMeta.alt || figId
        };
      }
    }
  }

  // 5. Leer capítulos según el <spine>
  const spineRefs = Array.from(opfDoc.querySelectorAll('spine > itemref'));
  let chapterEntries = spineRefs
    .map((ref) => manifestById.get(ref.getAttribute('idref')))
    .filter((it) => it && getEntry(it.fullPath));

  if (chapterEntries.length === 0) {
    chapterEntries = Array.from(manifestById.values()).filter((it) =>
      /(xhtml|html)$/i.test(it.mediaType || it.fullPath)
    );
  }

  const chapters = [];
  let stdFigCounter = 1;

  for (let idx = 0; idx < chapterEntries.length; idx++) {
    const chItem = chapterEntries[idx];
    const rawHtml = await getEntry(chItem.fullPath).async('text');

    // Intentar XML/XHTML primero, con fallback a HTML
    let parsedDoc = new DOMParser().parseFromString(rawHtml, 'application/xhtml+xml');
    if (parsedDoc.querySelector('parsererror')) {
      parsedDoc = new DOMParser().parseFromString(rawHtml, 'text/html');
    }

    const bodyEl = parsedDoc.body || parsedDoc.documentElement;
    if (!bodyEl) continue;

    // Importar nodos al documento actual para manipularlos limpiamente
    const container = document.createElement('div');
    container.innerHTML = bodyEl.innerHTML;

    // Eliminar scripts potencialmente inseguros
    container.querySelectorAll('script').forEach((s) => s.remove());

    // Reescribir rutas relativas de imágenes a Blob URLs
    const imgs = container.querySelectorAll('img');
    for (const img of imgs) {
      const origSrc = img.getAttribute('src') || '';
      const resolved = resolveRelativeZipPath(chItem.fullPath, origSrc);
      const asset = imageAssetsByPath.get(resolved) || await getImageAsset(resolved);
      if (asset) {
        img.setAttribute('src', asset.blobUrl);
        // Si no hay visual-sync.json, registrar como figura estándar navegable
        if (!syncData) {
          const figId = `std_fig_${stdFigCounter++}`;
          const figEl = img.closest('figure');
          const captionEl = figEl?.querySelector('figcaption');
          figures[figId] = {
            id: figId,
            blobUrl: asset.blobUrl,
            getDataUrl: asset.getDataUrl,
            alt: img.getAttribute('alt') || '',
            caption: (captionEl?.textContent || img.getAttribute('alt') || `Figura ${stdFigCounter - 1}`).trim()
          };
          img.setAttribute('data-std-fig', figId);
        }
      }
    }

    // Reescribir imágenes SVG (<image href|xlink:href>)
    container.querySelectorAll('image').forEach((svgImg) => {
      const href = svgImg.getAttribute('href') || svgImg.getAttribute('xlink:href');
      if (!href) return;
      const resolved = resolveRelativeZipPath(chItem.fullPath, href);
      const asset = imageAssetsByPath.get(resolved);
      if (asset) {
        svgImg.setAttribute('href', asset.blobUrl);
      }
    });

    const headingText =
      tocTitlesByPath.get(chItem.fullPath) ||
      container.querySelector('h1, h2, h3')?.textContent?.trim() ||
      parsedDoc.querySelector('title')?.textContent?.trim() ||
      `Capítulo ${idx + 1}`;

    chapters.push({
      id: chItem.id || `ch_${idx + 1}`,
      title: headingText,
      path: chItem.fullPath,
      html: container.innerHTML
    });
  }

  return {
    title: bookTitle,
    mode: syncData ? 'enriched' : 'standard',
    blobUrlsToRevoke,
    figures,
    syncData,
    chapters
  };
}

/* ============================================================================
 * Controlador principal de index.html (Reader + SyncEngine + Cast)
 * ========================================================================== */

class VisualBookController {
  constructor() {
    this.book = null;
    this.activeChapterIndex = 0;
    this.anchorByParagraphId = new Map();
    this.activeAnchor = null;
    this.activeParagraphEl = null;

    this.isPinned = false;
    this.showBox = true;
    this.manualZoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    this.fontSize = 18;

    this.frameSize = { width: 0, height: 0 };
    this.observer = null;
    this.visibleRatios = new Map();

    // Segunda pantalla (BroadcastChannel, Presentation API y PeerJS)
    this.channel = typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(SYNC_CHANNEL_NAME)
      : null;
    this.presentationConnection = null;
    this.popupWindow = null;
    this.peer = null;
    this.peerConnection = null;

    this.dom = {
      modeBadge: document.getElementById('modeBadge'),
      epubFileInput: document.getElementById('epubFileInput'),
      openEpubBtn: document.getElementById('openEpubBtn'),
      emptyOpenBtn: document.getElementById('emptyOpenBtn'),
      loadDemoBtn: document.getElementById('loadDemoBtn'),
      bannerDemoBtn: document.getElementById('bannerDemoBtn'),
      chapterSelect: document.getElementById('chapterSelect'),
      pinToggleBtn: document.getElementById('pinToggleBtn'),
      pinToggleLabel: document.getElementById('pinToggleLabel'),
      pinLockPath: document.getElementById('pinLockPath'),
      presentBtn: document.getElementById('presentBtn'),
      presentBtnLabel: document.getElementById('presentBtnLabel'),
      castingStatusBar: document.getElementById('castingStatusBar'),
      stopPresentBtn: document.getElementById('stopPresentBtn'),
      pairDeviceBtn: document.getElementById('pairDeviceBtn'),
      peerConnectDialog: document.getElementById('peerConnectDialog'),
      peerConnectForm: document.getElementById('peerConnectForm'),
      peerCodeInput: document.getElementById('peerCodeInput'),
      peerConnectError: document.getElementById('peerConnectError'),
      peerConnectCancelBtn: document.getElementById('peerConnectCancelBtn'),
      peerConnectSubmitBtn: document.getElementById('peerConnectSubmitBtn'),

      bookTitle: document.getElementById('bookTitle'),
      bookChapter: document.getElementById('bookChapter'),
      fontDecreaseBtn: document.getElementById('fontDecreaseBtn'),
      fontIncreaseBtn: document.getElementById('fontIncreaseBtn'),
      fontSizeLabel: document.getElementById('fontSizeLabel'),
      standardEpubBanner: document.getElementById('standardEpubBanner'),
      readerScroll: document.getElementById('readerScroll'),
      readerContent: document.getElementById('readerContent'),

      syncStatusPill: document.getElementById('syncStatusPill'),
      lecternFigName: document.getElementById('lecternFigName'),
      toggleBoxBtn: document.getElementById('toggleBoxBtn'),
      zoomOutBtn: document.getElementById('zoomOutBtn'),
      zoomInBtn: document.getElementById('zoomInBtn'),
      zoomReadout: document.getElementById('zoomReadout'),
      resetViewBtn: document.getElementById('resetViewBtn'),
      lecternStage: document.getElementById('lecternStage'),
      lecternPlaceholder: document.getElementById('lecternPlaceholder'),
      lecternMediaFrame: document.getElementById('lecternMediaFrame'),
      lecternImage: document.getElementById('lecternImage'),
      bboxOverlay: document.getElementById('bboxOverlay'),
      bboxLabel: document.getElementById('bboxLabel'),
      lecternCaption: document.getElementById('lecternCaption'),
      lecternKeyword: document.getElementById('lecternKeyword'),
      lecternReasoning: document.getElementById('lecternReasoning'),

      dropOverlay: document.getElementById('dropOverlay'),
      toast: document.getElementById('toast'),
      lecternPane: document.querySelector('.lectern-pane'),
      castFallbackDialog: document.getElementById('castFallbackDialog'),
      castFallbackReason: document.getElementById('castFallbackReason'),
      castFallbackWindowBtn: document.getElementById('castFallbackWindowBtn'),
      castFallbackFullscreenBtn: document.getElementById('castFallbackFullscreenBtn'),
      castFallbackCloseBtn: document.getElementById('castFallbackCloseBtn')
    };

    this.init();
  }

  init() {
    this.registerServiceWorker();
    this.setupPresentationAvailability();
    this.bindEvents();
    this.setupChannelListeners();
    this.applyFontSize(this.fontSize);
    this.checkAutoConnectParam();
  }

  checkAutoConnectParam() {
    const code = new URLSearchParams(window.location.search).get('connect');
    if (code && code.trim()) {
      this.connectToPeerDevice(code.trim());
    }
  }

  async setupPresentationAvailability() {
    if (typeof PresentationRequest === 'undefined') {
      console.log('[Presentation API] PresentationRequest no está disponible en este navegador.');
      return;
    }
    try {
      const presenterUrl = new URL('presenter.html', window.location.href).href;
      const request = new PresentationRequest([presenterUrl]);
      const availability = await request.getAvailability();
      console.log('[Presentation API] availability.value:', availability.value, '| presenterUrl:', presenterUrl);
      availability.addEventListener('change', () => {
        console.log('[Presentation API] availability.value cambió:', availability.value);
      });
    } catch (err) {
      console.log('[Presentation API] getAvailability() no disponible:', err?.name, err?.message);
    }
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('No se pudo registrar el Service Worker:', err);
      });
    }
  }

  bindEvents() {
    const triggerFilePicker = () => this.dom.epubFileInput?.click();
    this.dom.openEpubBtn?.addEventListener('click', triggerFilePicker);
    this.dom.emptyOpenBtn?.addEventListener('click', triggerFilePicker);

    this.dom.epubFileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.loadEpubFromFile(file);
      e.target.value = '';
    });

    this.dom.loadDemoBtn?.addEventListener('click', () => this.loadDemo());
    this.dom.bannerDemoBtn?.addEventListener('click', () => this.loadDemo());

    this.dom.chapterSelect?.addEventListener('change', (e) => {
      const idx = Number(e.target.value);
      if (!Number.isNaN(idx)) this.renderChapter(idx);
    });

    this.dom.pinToggleBtn?.addEventListener('click', () => {
      this.setPinned(!this.isPinned);
      this.showToast(this.isPinned ? 'Imagen fijada manualmente' : 'Sincronización con lectura reanudada');
    });

    this.dom.presentBtn?.addEventListener('click', async () => {
      const activeConn = window.presentationConnection || this.presentationConnection;
      if (activeConn && (activeConn.state === 'connected' || activeConn.state === 'connecting')) {
        activeConn.terminate();
        window.presentationConnection = null;
        this.presentationConnection = null;
        this.updatePresentButtonState(false);
        this.showToast('Proyección en segunda pantalla finalizada.');
        return;
      }

      if (typeof PresentationRequest === 'undefined') {
        const msg = 'Este navegador o contexto no es compatible con la W3C Presentation API.';
        this.showToast(msg, 5000);
        this.showCastFallbackNotice(msg);
        return;
      }

      try {
        const presenterUrl = new URL('presenter.html', window.location.href).href;
        const request = new PresentationRequest([presenterUrl]);
        const connection = await request.start();
        window.presentationConnection = connection;
        this.bindPresentationConnection(connection);
        await this.sendStateToPresentationConnection(connection);
        this.showToast('Conectado a pantalla externa vía Presentation API.');
      } catch (err) {
        const errName = err?.name || 'Error';
        const errMsg = err?.message || 'Sin detalles adicionales';
        const diagnostic = `${errName}: ${errMsg}`;
        console.warn('[Presentation API] request.start() falló:', errName, errMsg);

        if (errName === 'AbortError') {
          this.showToast(`Selección Cast cancelada (${diagnostic})`, 4500);
          return;
        }

        this.showToast(`Error Cast (${diagnostic})`, 5500);
        this.showCastFallbackNotice(
          `Error en Presentation API — ${diagnostic}`
        );
      }
    });

    this.dom.stopPresentBtn?.addEventListener('click', () => {
      this.stopSecondScreen();
    });

    this.dom.pairDeviceBtn?.addEventListener('click', () => {
      this.openPeerConnectDialog();
    });

    this.dom.peerConnectCancelBtn?.addEventListener('click', () => {
      this.closePeerConnectDialog();
    });

    this.dom.peerConnectForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawCode = this.dom.peerCodeInput?.value || '';
      await this.connectToPeerDevice(rawCode);
    });

    this.dom.castFallbackWindowBtn?.addEventListener('click', () => {
      this.hideCastFallbackNotice();
      this.openBroadcastPresenterWindow();
    });

    this.dom.castFallbackFullscreenBtn?.addEventListener('click', () => {
      this.hideCastFallbackNotice();
      this.dom.lecternPane?.requestFullscreen?.().catch(() => {
        this.showToast('No se pudo activar pantalla completa en este navegador.');
      });
    });

    this.dom.castFallbackCloseBtn?.addEventListener('click', () => {
      this.hideCastFallbackNotice();
    });

    this.dom.fontDecreaseBtn?.addEventListener('click', () => this.applyFontSize(this.fontSize - 2));
    this.dom.fontIncreaseBtn?.addEventListener('click', () => this.applyFontSize(this.fontSize + 2));

    // Controles del Atril Visual
    this.dom.toggleBoxBtn?.addEventListener('click', () => {
      this.showBox = !this.showBox;
      this.dom.toggleBoxBtn.classList.toggle('is-active', this.showBox);
      this.dom.toggleBoxBtn.setAttribute('aria-pressed', String(this.showBox));
      this.updateLecternTransform();
      this.broadcastState();
    });

    this.dom.zoomInBtn?.addEventListener('click', () => this.adjustZoom(0.25));
    this.dom.zoomOutBtn?.addEventListener('click', () => this.adjustZoom(-0.25));
    this.dom.resetViewBtn?.addEventListener('click', () => {
      this.manualZoom = 1.0;
      this.panX = 0;
      this.panY = 0;
      this.updateLecternTransform();
      this.broadcastState();
    });

    // Zoom con rueda del ratón en el Atril Visual
    this.dom.lecternStage?.addEventListener('wheel', (e) => {
      if (!this.activeAnchor) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      this.adjustZoom(delta);
    }, { passive: false });

    // Pan manual arrastrando la imagen en el Atril
    this.bindStagePan();

    // Recalcular layout al redimensionar
    window.addEventListener('resize', () => this.recomputeFrameAndTransform());

    // Al cargar imagen en el atril, calcular dimensiones exactas
    this.dom.lecternImage?.addEventListener('load', () => {
      this.recomputeFrameAndTransform();
    });

    // Scroll fallback para extremos del capítulo
    this.dom.readerScroll?.addEventListener('scroll', () => this.handleScrollEdges(), { passive: true });

    // Drag & Drop global de archivos .epub
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      this.dom.dropOverlay?.classList.add('is-visible');
    });
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) this.dom.dropOverlay?.classList.remove('is-visible');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      this.dom.dropOverlay?.classList.remove('is-visible');
      const file = e.dataTransfer?.files?.[0];
      if (file && file.name.toLowerCase().endsWith('.epub')) {
        this.loadEpubFromFile(file);
      } else if (file) {
        this.showToast('Por favor suelta un archivo .epub válido.');
      }
    });
  }

  bindStagePan() {
    const stage = this.dom.lecternStage;
    const frame = this.dom.lecternMediaFrame;
    if (!stage || !frame) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let basePanX = 0;
    let basePanY = 0;

    stage.addEventListener('pointerdown', (e) => {
      if (!this.activeAnchor) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      basePanX = this.panX;
      basePanY = this.panY;
      stage.classList.add('is-dragging');
      frame.classList.add('no-transition');
      stage.setPointerCapture(e.pointerId);
    });

    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.panX = basePanX + (e.clientX - startX);
      this.panY = basePanY + (e.clientY - startY);
      this.updateLecternTransform();
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
      frame.classList.remove('no-transition');
      if (stage.hasPointerCapture?.(e.pointerId)) {
        stage.releasePointerCapture(e.pointerId);
      }
      this.broadcastState();
    };

    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  }

  setupChannelListeners() {
    if (!this.channel) return;
    this.channel.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'PRESENTER_READY') {
        this.updatePresentButtonState(true);
        this.broadcastState();
      } else if (msg.type === 'PRESENTER_CLOSED') {
        if (!this.presentationConnection) {
          this.updatePresentButtonState(false);
        }
      }
    };
  }

  applyFontSize(px) {
    this.fontSize = clamp(px, 14, 28);
    document.documentElement.style.setProperty('--reader-font-size', `${this.fontSize}px`);
    if (this.dom.fontSizeLabel) {
      this.dom.fontSizeLabel.textContent = `${this.fontSize}px`;
    }
  }

  adjustZoom(delta) {
    if (!this.activeAnchor) return;
    this.manualZoom = clamp(Number((this.manualZoom + delta).toFixed(2)), 0.5, 3.0);
    this.updateLecternTransform();
    this.broadcastState();
  }

  setPinned(pinned) {
    this.isPinned = pinned;
    const btn = this.dom.pinToggleBtn;
    if (btn) {
      btn.classList.toggle('is-pinned', pinned);
      btn.setAttribute('aria-pressed', String(pinned));
    }
    if (this.dom.pinToggleLabel) {
      this.dom.pinToggleLabel.textContent = pinned ? 'Imagen fijada' : 'Fijar imagen';
    }
    if (this.dom.pinLockPath) {
      // Candado cerrado vs abierto
      this.dom.pinLockPath.setAttribute(
        'd',
        pinned ? 'M7 11V7a5 5 0 0 1 10 0v4' : 'M7 11V7a5 5 0 0 1 9.9-1'
      );
    }
    if (this.activeParagraphEl) {
      this.activeParagraphEl.classList.toggle('is-pinned-sync', pinned);
    }
    this.updateSyncStatusPill();
    this.broadcastState();
  }

  updateSyncStatusPill() {
    const pill = this.dom.syncStatusPill;
    if (!pill) return;
    pill.classList.toggle('is-pinned', this.isPinned);
    if (!this.book) {
      pill.textContent = 'En espera';
    } else if (this.isPinned) {
      pill.textContent = 'Candado activo';
    } else if (this.book.mode === 'standard') {
      pill.textContent = 'EPUB estándar';
    } else {
      pill.textContent = 'Sincronizado';
    }
  }

  cleanupBookResources() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.visibleRatios.clear();
    if (this.book?.blobUrlsToRevoke) {
      this.book.blobUrlsToRevoke.forEach((url) => URL.revokeObjectURL(url));
    }
    this.activeAnchor = null;
    this.activeParagraphEl = null;
  }

  async loadEpubFromFile(file) {
    try {
      this.showToast(`Abriendo ${file.name}…`);
      this.cleanupBookResources();
      const parsed = await parseEpubFile(file);
      this.mountBook(parsed);
      this.showToast(
        parsed.mode === 'enriched'
          ? `Cargado: ${parsed.title} (Visual-Sync)`
          : `Cargado: ${parsed.title} (EPUB estándar)`
      );
    } catch (err) {
      console.error(err);
      this.showToast(err.message || 'No se pudo leer el archivo EPUB.');
    }
  }

  loadDemo() {
    this.cleanupBookResources();
    const demoBook = createDemoBookData();
    this.mountBook(demoBook);
    this.showToast('Modo demostración cargado: Fisiología Renal');
  }

  mountBook(book) {
    this.book = book;
    this.isPinned = false;
    this.manualZoom = 1.0;
    this.panX = 0;
    this.panY = 0;

    // Indexar anclajes de visual-sync.json por paragraph_id
    this.anchorByParagraphId.clear();
    if (book.syncData?.anchors) {
      for (const anchor of book.syncData.anchors) {
        if (anchor.paragraph_id && !this.anchorByParagraphId.has(anchor.paragraph_id)) {
          this.anchorByParagraphId.set(anchor.paragraph_id, anchor);
        }
      }
    }

    // Actualizar barra superior y metadatos
    this.dom.bookTitle.textContent = book.title;
    this.dom.pinToggleBtn.disabled = false;
    this.setPinned(false);

    const badge = this.dom.modeBadge;
    badge.classList.remove('is-enriched', 'is-standard');
    if (book.mode === 'enriched' || book.mode === 'demo') {
      badge.textContent = book.mode === 'demo' ? 'Demo Visual-Sync' : 'EPUB3 Visual-Sync';
      badge.classList.add('is-enriched');
      this.dom.standardEpubBanner.hidden = true;
    } else {
      badge.textContent = 'EPUB Estándar';
      badge.classList.add('is-standard');
      this.dom.standardEpubBanner.hidden = false;
    }

    // Poblar selector de capítulos
    const select = this.dom.chapterSelect;
    select.innerHTML = '';
    book.chapters.forEach((ch, index) => {
      const opt = document.createElement('option');
      opt.value = String(index);
      opt.textContent = ch.title;
      select.appendChild(opt);
    });
    select.disabled = book.chapters.length === 0;

    this.renderChapter(0);
  }

  renderChapter(index) {
    if (!this.book || !this.book.chapters[index]) return;
    this.activeChapterIndex = index;
    const chapter = this.book.chapters[index];

    this.dom.chapterSelect.value = String(index);
    this.dom.bookChapter.textContent = chapter.title;
    this.dom.readerContent.innerHTML = chapter.html;
    this.dom.readerScroll.scrollTop = 0;

    this.enhanceParagraphs();
    this.setupIntersectionObserver();

    // Activar el primer elemento visual del capítulo automáticamente
    const firstVisual = this.dom.readerContent.querySelector('[data-fig], img[data-std-fig]');
    if (firstVisual) {
      if (firstVisual.matches('[data-fig]')) {
        this.activateParagraphElement(firstVisual, { force: true });
      } else {
        const figId = firstVisual.getAttribute('data-std-fig');
        this.activateAnchor({
          figure_id: figId,
          bounding_box: [0, 0, 1000, 1000],
          keyword: null,
          zoom_level: 1.0,
          reasoning: 'Imagen extraída de EPUB estándar (sin visual-sync.json).'
        });
      }
    } else {
      this.clearLectern();
    }
  }

  enhanceParagraphs() {
    const paragraphs = this.dom.readerContent.querySelectorAll('p[data-fig]');
    paragraphs.forEach((pEl) => {
      const figId = pEl.getAttribute('data-fig');
      const pid = pEl.getAttribute('id') || '';
      const anchorMeta = this.anchorByParagraphId.get(pid);
      const keyword = anchorMeta?.keyword || null;

      // Resaltar palabra clave en nodos de texto sin alterar etiquetas existentes
      if (keyword) {
        this.highlightKeywordInElement(pEl, keyword);
      }

      // Añadir chip interactivo al principio del párrafo
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'para-fig-chip';
      chip.title = 'Clic para fijar esta figura en el Atril Visual';
      chip.textContent = keyword ? `◈ ${keyword}` : `◈ ${figId}`;
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        this.activateParagraphElement(pEl, { force: true });
        this.setPinned(true);
        this.showToast(`Fijado en "${keyword || figId}"`);
      });
      pEl.prepend(chip);

      // Click en el párrafo también enfoca la zona
      pEl.addEventListener('click', (e) => {
        if (e.target.closest('.visual-keyword') || e.target.closest('.para-fig-chip')) return;
        this.activateParagraphElement(pEl, { force: true });
      });
    });

    // En EPUB estándar o figuras inline, permitir clic en imágenes para enfocarlas
    this.dom.readerContent.querySelectorAll('figure img, img[data-std-fig]').forEach((img) => {
      img.addEventListener('click', () => {
        const figId = img.getAttribute('data-std-fig') || img.getAttribute('data-fig-id');
        if (figId && this.book.figures[figId]) {
          this.activateAnchor({
            figure_id: figId,
            bounding_box: [0, 0, 1000, 1000],
            keyword: null,
            zoom_level: 1.0,
            reasoning: 'Vista completa seleccionada desde el texto.'
          });
          this.setPinned(true);
        }
      });
    });
  }

  highlightKeywordInElement(rootEl, keyword) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'i');
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);

    let textNode;
    while ((textNode = walker.nextNode())) {
      if (textNode.parentElement?.closest('.para-fig-chip, .visual-keyword')) continue;
      const match = regex.exec(textNode.nodeValue);
      if (!match) continue;

      const idx = match.index;
      const matchedText = match[1];
      const before = textNode.nodeValue.slice(0, idx);
      const after = textNode.nodeValue.slice(idx + matchedText.length);

      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));

      const mark = document.createElement('mark');
      mark.className = 'visual-keyword';
      mark.textContent = matchedText;
      mark.title = 'Toca para fijar el Atril Visual en esta estructura';
      mark.setAttribute('role', 'button');
      mark.setAttribute('tabindex', '0');

      const triggerPin = (ev) => {
        ev.stopPropagation();
        this.activateParagraphElement(rootEl, { force: true });
        this.setPinned(true);
        this.showToast(`Fijado en palabra clave: "${matchedText}"`);
      };
      mark.addEventListener('click', triggerPin);
      mark.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          triggerPin(ev);
        }
      });

      frag.appendChild(mark);
      if (after) frag.appendChild(document.createTextNode(after));

      textNode.parentNode.replaceChild(frag, textNode);
      break;
    }
  }

  setupIntersectionObserver() {
    if (this.observer) {
      this.observer.disconnect();
    }
    this.visibleRatios.clear();

    const targets = this.dom.readerContent.querySelectorAll(
      this.book.mode === 'standard' ? 'img[data-std-fig]' : 'p[data-fig]'
    );
    if (!targets.length) return;

    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            this.visibleRatios.set(entry.target, entry.intersectionRatio);
          } else {
            this.visibleRatios.delete(entry.target);
          }
        }
        if (this.isPinned) return;
        this.selectBestVisibleElement();
      },
      {
        root: this.dom.readerScroll,
        rootMargin: '-18% 0px -52% 0px',
        threshold: [0, 0.25, 0.5, 0.75, 1.0]
      }
    );

    targets.forEach((el) => this.observer.observe(el));
  }

  selectBestVisibleElement() {
    if (this.visibleRatios.size === 0) return;

    const scrollRect = this.dom.readerScroll.getBoundingClientRect();
    const focalY = scrollRect.top + scrollRect.height * 0.34;

    let bestEl = null;
    let bestScore = -Infinity;

    for (const [el, ratio] of this.visibleRatios.entries()) {
      const rect = el.getBoundingClientRect();
      const elCenterY = rect.top + rect.height / 2;
      const distPenalty = Math.abs(elCenterY - focalY) / Math.max(1, scrollRect.height);
      const score = ratio - distPenalty * 0.65;
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }

    if (!bestEl) return;

    if (bestEl.matches('[data-fig]')) {
      if (bestEl !== this.activeParagraphEl) {
        this.activateParagraphElement(bestEl);
      }
    } else if (bestEl.matches('img[data-std-fig]')) {
      const figId = bestEl.getAttribute('data-std-fig');
      if (this.activeAnchor?.figure_id !== figId) {
        this.activateAnchor({
          figure_id: figId,
          bounding_box: [0, 0, 1000, 1000],
          keyword: null,
          zoom_level: 1.0,
          reasoning: 'Imagen detectada durante el desplazamiento.'
        });
      }
    }
  }

  handleScrollEdges() {
    if (this.isPinned || !this.book || this.book.mode === 'standard') return;
    const scroller = this.dom.readerScroll;
    const targets = this.dom.readerContent.querySelectorAll('p[data-fig]');
    if (!targets.length) return;

    if (scroller.scrollTop <= 12) {
      const first = targets[0];
      if (first !== this.activeParagraphEl) this.activateParagraphElement(first);
    } else if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 16) {
      const last = targets[targets.length - 1];
      if (last !== this.activeParagraphEl) this.activateParagraphElement(last);
    }
  }

  activateParagraphElement(pEl, { force = false } = {}) {
    if (!pEl || (!force && this.isPinned)) return;

    if (this.activeParagraphEl) {
      this.activeParagraphEl.classList.remove('is-active-sync', 'is-pinned-sync');
    }

    this.activeParagraphEl = pEl;
    pEl.classList.add('is-active-sync');
    if (this.isPinned) pEl.classList.add('is-pinned-sync');

    const pid = pEl.getAttribute('id') || '';
    const figId = pEl.getAttribute('data-fig');
    const rawBox = pEl.getAttribute('data-box');
    const meta = this.anchorByParagraphId.get(pid);

    let box = meta?.bounding_box || [0, 0, 1000, 1000];
    if (rawBox) {
      try {
        const parsedBox = JSON.parse(rawBox);
        if (Array.isArray(parsedBox) && parsedBox.length === 4) {
          box = parsedBox;
        }
      } catch (_) {
        // Fallback a meta.bounding_box
      }
    }

    this.activateAnchor({
      paragraph_id: pid,
      figure_id: figId,
      bounding_box: box,
      keyword: meta?.keyword || null,
      zoom_level: meta?.zoom_level ?? null,
      reasoning: meta?.reasoning || ''
    });
  }

  activateAnchor(anchor) {
    const figure = this.book?.figures?.[anchor.figure_id];
    if (!figure) return;

    this.activeAnchor = anchor;
    // Al cambiar de anclaje por lectura, reiniciar ajustes manuales de zoom/pan
    this.manualZoom = 1.0;
    this.panX = 0;
    this.panY = 0;

    this.dom.lecternPlaceholder.hidden = true;
    this.dom.lecternMediaFrame.hidden = false;

    if (this.dom.lecternImage.getAttribute('src') !== figure.blobUrl) {
      this.dom.lecternImage.src = figure.blobUrl;
      this.dom.lecternImage.alt = figure.alt || figure.caption || '';
    }

    this.dom.lecternFigName.textContent = anchor.figure_id;
    this.dom.lecternCaption.textContent = figure.caption || figure.alt || anchor.figure_id;

    if (anchor.keyword) {
      this.dom.lecternKeyword.textContent = anchor.keyword;
      this.dom.lecternKeyword.hidden = false;
    } else {
      this.dom.lecternKeyword.hidden = true;
    }

    this.dom.lecternReasoning.textContent =
      anchor.reasoning || 'Región visual sincronizada con el párrafo actual.';

    this.recomputeFrameAndTransform();
    this.broadcastState();
  }

  clearLectern() {
    this.activeAnchor = null;
    this.dom.lecternMediaFrame.hidden = true;
    this.dom.lecternPlaceholder.hidden = false;
    this.dom.lecternFigName.textContent = 'Sin figuras en este capítulo';
    this.dom.lecternCaption.textContent = this.book?.chapters[this.activeChapterIndex]?.title || '';
    this.dom.lecternKeyword.hidden = true;
    this.dom.lecternReasoning.textContent = 'Este capítulo no contiene ilustraciones vinculadas.';
  }

  recomputeFrameAndTransform() {
    const img = this.dom.lecternImage;
    const stage = this.dom.lecternStage;
    const frame = this.dom.lecternMediaFrame;
    if (!img || !stage || !frame || frame.hidden) return;

    const naturalW = img.naturalWidth || 1000;
    const naturalH = img.naturalHeight || 720;
    const rect = stage.getBoundingClientRect();

    this.frameSize = computeMediaFrameSize(naturalW, naturalH, rect.width, rect.height, 40);
    frame.style.width = `${this.frameSize.width}px`;
    frame.style.height = `${this.frameSize.height}px`;

    this.updateLecternTransform();
  }

  updateLecternTransform() {
    const frame = this.dom.lecternMediaFrame;
    const stage = this.dom.lecternStage;
    if (!frame || !stage || !this.activeAnchor || frame.hidden) return;

    const rect = stage.getBoundingClientRect();
    const result = computeBoxTransform({
      box: this.activeAnchor.bounding_box,
      frameW: this.frameSize.width,
      frameH: this.frameSize.height,
      stageW: rect.width,
      stageH: rect.height,
      manualZoomFactor: this.manualZoom,
      panOffsetX: this.panX,
      panOffsetY: this.panY,
      suggestedZoom: this.activeAnchor.zoom_level
    });

    frame.style.transform = result.css;
    if (this.dom.zoomReadout) {
      this.dom.zoomReadout.textContent = `${result.scale.toFixed(1)}x`;
    }

    applyBoundingBoxOverlay(
      this.dom.bboxOverlay,
      this.dom.bboxLabel,
      this.activeAnchor.bounding_box,
      this.activeAnchor.keyword,
      this.showBox
    );
  }

  /* ==========================================================================
   * Segunda Pantalla: Presentation API (Cast) + Aviso y Fallback BroadcastChannel
   * ======================================================================== */

  showCastFallbackNotice(reasonText) {
    if (this.dom.castFallbackReason) {
      this.dom.castFallbackReason.textContent = reasonText;
    }
    if (this.dom.castFallbackDialog) {
      this.dom.castFallbackDialog.hidden = false;
    } else {
      this.showToast(reasonText);
    }
  }

  hideCastFallbackNotice() {
    if (this.dom.castFallbackDialog) {
      this.dom.castFallbackDialog.hidden = true;
    }
  }

  bindPresentationConnection(connection) {
    this.presentationConnection = connection;
    window.presentationConnection = connection;

    const onConnected = () => {
      this.updatePresentButtonState(true);
      this.sendStateToPresentationConnection(connection);
    };
    if (connection.state === 'connected') {
      onConnected();
    }
    connection.addEventListener('connect', onConnected);
    connection.addEventListener('close', () => {
      if (window.presentationConnection === connection) {
        window.presentationConnection = null;
      }
      this.presentationConnection = null;
      this.updatePresentButtonState(false);
      this.showToast('Conexión Cast cerrada.');
    });
    connection.addEventListener('terminate', () => {
      if (window.presentationConnection === connection) {
        window.presentationConnection = null;
      }
      this.presentationConnection = null;
      this.updatePresentButtonState(false);
    });
  }

  async ensureFigureDataUrl(figure) {
    if (!figure) return null;
    if (figure.dataUrl) return figure.dataUrl;

    if (typeof figure.getDataUrl === 'function') {
      try {
        figure.dataUrl = await figure.getDataUrl();
        return figure.dataUrl;
      } catch (_) {
        // Intentar fallback vía fetch(blobUrl)
      }
    }

    if (figure.blob instanceof Blob) {
      figure.dataUrl = await blobToDataUrl(figure.blob);
      return figure.dataUrl;
    }

    if (figure.blobUrl) {
      const resp = await fetch(figure.blobUrl);
      const blob = await resp.blob();
      figure.dataUrl = await blobToDataUrl(blob);
      return figure.dataUrl;
    }

    return null;
  }

  async buildSyncPayload({ requireDataUrl = false } = {}) {
    if (!this.book || !this.activeAnchor) return null;
    const figure = this.book.figures?.[this.activeAnchor.figure_id];
    if (!figure) return null;

    let imageDataUrl = null;
    try {
      imageDataUrl = await this.ensureFigureDataUrl(figure);
    } catch (err) {
      console.warn('No se pudo convertir la imagen a Data URL:', err);
    }

    if (requireDataUrl && !imageDataUrl) {
      return null;
    }

    return {
      type: 'SYNC_STATE',
      timestamp: Date.now(),
      bookTitle: this.book.title,
      chapterTitle: this.book.chapters[this.activeChapterIndex]?.title || '',
      figureId: this.activeAnchor.figure_id,
      imageDataUrl,
      imageSrc: imageDataUrl || figure.blobUrl,
      alt: figure.alt || '',
      caption: figure.caption || '',
      keyword: this.activeAnchor.keyword || null,
      reasoning: this.activeAnchor.reasoning || '',
      boundingBox: this.activeAnchor.bounding_box || [0, 0, 1000, 1000],
      zoomLevel: this.activeAnchor.zoom_level ?? null,
      manualZoom: this.manualZoom,
      panX: this.panX,
      panY: this.panY,
      showBox: this.showBox,
      isPinned: this.isPinned
    };
  }

  async sendStateToPresentationConnection(connection) {
    const conn = connection || window.presentationConnection || this.presentationConnection;
    if (!conn || conn.state !== 'connected') return;

    const payload = await this.buildSyncPayload({ requireDataUrl: true });
    if (!payload) return;

    try {
      conn.send(JSON.stringify(payload));
    } catch (err) {
      console.warn('Error enviando estado por Presentation API:', err);
    }
  }

  openBroadcastPresenterWindow() {
    if (this.popupWindow && !this.popupWindow.closed) {
      this.popupWindow.focus();
      this.broadcastState();
      return;
    }
    this.popupWindow = window.open(
      './presenter.html',
      'VisualBookPresenter',
      'width=1280,height=760,menubar=no,toolbar=no,location=no'
    );
    if (!this.popupWindow) {
      this.showToast('Permite ventanas emergentes o abre presenter.html en otra pestaña.');
      return;
    }
    this.updatePresentButtonState(true);
    this.showToast('Segunda pantalla abierta vía BroadcastChannel.');
  }

  stopSecondScreen() {
    const activeConn = window.presentationConnection || this.presentationConnection;
    if (activeConn && (activeConn.state === 'connected' || activeConn.state === 'connecting')) {
      try {
        activeConn.terminate();
      } catch (_) {
        // Ignorar errores si ya estaba cerrándose
      }
    }
    window.presentationConnection = null;
    this.presentationConnection = null;

    if (this.peerConnection) {
      try {
        if (this.peerConnection.open) {
          this.peerConnection.send({ type: 'STOP_PRESENTATION' });
        }
        this.peerConnection.close();
      } catch (_) {
        // Ignorar errores al cerrar PeerConnection
      }
    }
    this.peerConnection = null;
    window.peerConnection = null;

    if (this.channel) {
      this.channel.postMessage({ type: 'STOP_PRESENTATION' });
    }

    if (this.popupWindow && !this.popupWindow.closed) {
      try {
        this.popupWindow.close();
      } catch (_) {
        // Ignorar si el navegador bloquea el cierre
      }
    }
    this.popupWindow = null;

    this.updatePresentButtonState(false);
    this.showToast('Proyección detenida. Vista dividida restaurada.');
  }

  /* ==========================================================================
   * Conexión directa entre dispositivos (PC <-> Tablet) vía PeerJS
   * ======================================================================== */

  normalizePeerCode(raw) {
    const clean = String(raw || '').trim().toUpperCase();
    if (/^\d{4}$/.test(clean)) return `VB-${clean}`;
    return clean;
  }

  openPeerConnectDialog() {
    if (!this.dom.peerConnectDialog) return;
    if (this.dom.peerConnectError) {
      this.dom.peerConnectError.hidden = true;
      this.dom.peerConnectError.textContent = '';
    }
    this.dom.peerConnectDialog.hidden = false;
    setTimeout(() => this.dom.peerCodeInput?.focus(), 40);
  }

  closePeerConnectDialog() {
    if (this.dom.peerConnectDialog) {
      this.dom.peerConnectDialog.hidden = true;
    }
  }

  setPeerDialogError(message) {
    if (this.dom.peerConnectError && !this.dom.peerConnectDialog?.hidden) {
      this.dom.peerConnectError.textContent = message;
      this.dom.peerConnectError.hidden = false;
    } else {
      this.showToast(message, 4500);
    }
  }

  ensureLocalPeer() {
    if (typeof window.Peer === 'undefined') {
      throw new Error('La librería PeerJS no está cargada. Verifica tu conexión a internet.');
    }
    if (this.peer && !this.peer.destroyed && this.peer.open) {
      return Promise.resolve(this.peer);
    }

    return new Promise((resolve, reject) => {
      if (this.peer && !this.peer.destroyed) {
        this.peer.once('open', () => resolve(this.peer));
        this.peer.once('error', (err) => reject(err));
        return;
      }

      const peer = new window.Peer();
      this.peer = peer;

      const onOpen = () => {
        peer.off('error', onError);
        resolve(peer);
      };
      const onError = (err) => {
        peer.off('open', onOpen);
        reject(err);
      };

      peer.once('open', onOpen);
      peer.once('error', onError);
    });
  }

  async connectToPeerDevice(rawCode) {
    const targetId = this.normalizePeerCode(rawCode);
    if (!targetId) {
      this.setPeerDialogError('Ingresa el código de 4 dígitos mostrado en presenter.html.');
      return;
    }

    if (this.dom.peerConnectSubmitBtn) {
      this.dom.peerConnectSubmitBtn.disabled = true;
      this.dom.peerConnectSubmitBtn.textContent = 'Conectando…';
    }
    if (this.dom.peerConnectError) {
      this.dom.peerConnectError.hidden = true;
    }

    try {
      const peer = await this.ensureLocalPeer();

      if (this.peerConnection && this.peerConnection.open) {
        this.peerConnection.close();
      }

      const conn = peer.connect(targetId, { reliable: true });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Tiempo de espera agotado intentando conectar con "${targetId}".`));
        }, 12000);

        const cleanup = () => {
          clearTimeout(timer);
          peer.off('error', onPeerError);
        };

        const onPeerError = (err) => {
          cleanup();
          reject(new Error(err?.type === 'peer-unavailable'
            ? `No se encontró el dispositivo "${targetId}". Verifica que presenter.html esté abierto.`
            : `Error PeerJS (${err?.type || err?.message || 'desconocido'})`));
        };

        peer.on('error', onPeerError);

        conn.on('open', () => {
          cleanup();
          resolve();
        });

        conn.on('error', (err) => {
          cleanup();
          reject(err);
        });
      });

      this.bindPeerConnection(conn);
      this.closePeerConnectDialog();
      this.updatePresentButtonState(true);
      await this.sendStateToPeerConnection(conn);
      this.showToast(`Conectado a segunda pantalla (${targetId}).`);
    } catch (err) {
      this.setPeerDialogError(err?.message || 'No se pudo establecer la conexión PeerJS.');
    } finally {
      if (this.dom.peerConnectSubmitBtn) {
        this.dom.peerConnectSubmitBtn.disabled = false;
        this.dom.peerConnectSubmitBtn.textContent = 'Conectar';
      }
    }
  }

  bindPeerConnection(conn) {
    this.peerConnection = conn;
    window.peerConnection = conn;

    conn.on('data', (msg) => {
      if (msg && typeof msg === 'object' && msg.type === 'PRESENTER_READY') {
        this.sendStateToPeerConnection(conn);
      }
    });

    conn.on('close', () => {
      if (this.peerConnection === conn) {
        this.peerConnection = null;
        window.peerConnection = null;
        if (!this.presentationConnection && (!this.popupWindow || this.popupWindow.closed)) {
          this.updatePresentButtonState(false);
          this.showToast('Dispositivo remoto desconectado.');
        }
      }
    });

    conn.on('error', (err) => {
      console.warn('Error en conexión PeerJS:', err);
    });
  }

  async sendStateToPeerConnection(conn) {
    const targetConn = conn || this.peerConnection;
    if (!targetConn || !targetConn.open) return;

    const payload = await this.buildSyncPayload({ requireDataUrl: true });
    if (!payload) return;

    try {
      targetConn.send(payload);
    } catch (err) {
      console.warn('Error enviando estado por PeerJS:', err);
    }
  }

  updatePresentButtonState(active) {
    document.body.classList.toggle('casting-active', active);

    if (this.dom.castingStatusBar) {
      this.dom.castingStatusBar.hidden = !active;
    }
    if (this.dom.presentBtn) {
      this.dom.presentBtn.hidden = active;
      this.dom.presentBtn.classList.toggle('is-casting', active);
    }
    if (this.dom.presentBtnLabel) {
      this.dom.presentBtnLabel.textContent = active ? 'Proyectando' : 'Proyectar';
    }

    if (!active) {
      requestAnimationFrame(() => this.recomputeFrameAndTransform());
    }
  }

  async broadcastState() {
    const payload = await this.buildSyncPayload({ requireDataUrl: false });
    if (!payload) return;

    if (this.channel) {
      this.channel.postMessage(payload);
    }

    const conn = window.presentationConnection || this.presentationConnection;
    if (conn && conn.state === 'connected' && payload.imageDataUrl) {
      try {
        conn.send(JSON.stringify(payload));
      } catch (err) {
        console.warn('Error enviando estado por Presentation API:', err);
      }
    }

    if (this.peerConnection && this.peerConnection.open && payload.imageDataUrl) {
      try {
        this.peerConnection.send(payload);
      } catch (err) {
        console.warn('Error enviando estado por PeerJS:', err);
      }
    }
  }

  showToast(message, durationMs = 2800) {
    const el = this.dom.toast;
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, durationMs);
  }
}

// Inicializar solo cuando se carga en index.html (detectando el contenedor principal del lector)
if (document.getElementById('readerContent')) {
  window.addEventListener('DOMContentLoaded', () => {
    window.visualBookController = new VisualBookController();
  });
}
