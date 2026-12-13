/**
 * PdfEditor — Editor de PDFs con sistema de compra.
 * - Todos los usuarios ven la tira de miniaturas.
 * - Preview gratuito: página 1 solo (sin edición).
 * - Acceso completo: $25 USD deducidos del balance.
 * - Admin: acceso gratuito a todo.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { API } from './api';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).href;

const SCALE       = 1.5;
const THUMB_SCALE = 0.35;

function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ── CSS ─────────────────────────────────────────────────────── */
const css = `
/* Tira horizontal */
.pdf-strip {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  overflow-x: auto;
  overflow-y: hidden;
  border-bottom: 1px solid rgba(255,255,255,0.08);
  background: rgba(0,0,0,0.15);
  scrollbar-width: thin;
  scrollbar-color: rgba(255,255,255,0.12) transparent;
}
.pdf-strip::-webkit-scrollbar { height: 5px; }
.pdf-strip::-webkit-scrollbar-track { background: transparent; }
.pdf-strip::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 3px; }

/* Card de PDF */
.pdf-strip-card {
  flex-shrink: 0;
  width: 108px;
  background: rgba(255,255,255,0.04);
  border: 1.5px solid rgba(255,255,255,0.08);
  border-radius: 9px;
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
  position: relative;
  display: flex;
  flex-direction: column;
}
.pdf-strip-card:hover { border-color: rgba(249,115,22,0.5); transform: translateY(-2px); box-shadow: 0 5px 18px rgba(0,0,0,0.4); }
.pdf-strip-card.active { border-color: #f97316; box-shadow: 0 0 0 2px rgba(249,115,22,0.28); }
.pdf-strip-card.active::after {
  content: '✓'; position: absolute; top: 5px; right: 5px;
  width: 18px; height: 18px; background: #f97316; color: #fff;
  border-radius: 50%; font-size: 10px; font-weight: 700;
  display: flex; align-items: center; justify-content: center;
  line-height: 18px; text-align: center; pointer-events: none;
}
/* Badge candado en PDFs no comprados */
.pdf-strip-card.locked::before {
  content: '🔒'; position: absolute; top: 5px; left: 5px;
  font-size: 11px; line-height: 1; pointer-events: none;
  background: rgba(0,0,0,0.55); border-radius: 4px; padding: 1px 3px;
}
.pdf-strip-img { width: 100%; aspect-ratio: 0.707; object-fit: cover; object-position: top; background: #e8e4dc; display: block; }
.pdf-strip-placeholder { width: 100%; aspect-ratio: 0.707; background: linear-gradient(135deg,#2a2a2e 0%,#1f1f24 100%); display: flex; align-items: center; justify-content: center; }
.pdf-strip-footer { padding: 6px 7px 7px; display: flex; align-items: flex-start; justify-content: space-between; gap: 3px; }
.pdf-strip-name { font-size: 11px; font-weight: 700; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: rgba(229,231,235,0.95); flex: 1; min-width: 0; word-break: break-word; }
.pdf-strip-size { font-size: 9.5px; color: rgba(229,231,235,0.45); margin-top: 2px; }
.pdf-strip-del { background: none; border: none; color: #f87171; cursor: pointer; opacity: 0; padding: 1px 2px; font-size: 11px; transition: opacity 0.15s; flex-shrink: 0; margin-top: -1px; line-height: 1; }
.pdf-strip-card:hover .pdf-strip-del { opacity: 0.7; }
.pdf-strip-card:hover .pdf-strip-del:hover { opacity: 1; }

/* Botón subir en la tira */
.pdf-strip-upload-btn {
  flex-shrink: 0; width: 108px; min-height: 130px;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px;
  border: 1.5px dashed rgba(249,115,22,0.35); border-radius: 9px;
  background: rgba(249,115,22,0.04); cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
  color: rgba(249,115,22,0.7); font-size: 11px; font-weight: 600; align-self: stretch;
}
.pdf-strip-upload-btn:hover { border-color: rgba(249,115,22,0.7); background: rgba(249,115,22,0.08); color: #f97316; }

/* Overlay de compra sobre el editor */
.pdf-paywall-overlay {
  position: absolute; inset: 0;
  background: linear-gradient(to bottom, transparent 55%, rgba(10,10,12,0.97) 72%, rgba(10,10,12,1) 100%);
  display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
  padding-bottom: 40px; gap: 10px; pointer-events: none;
}
.pdf-paywall-box {
  background: rgba(18,18,22,0.97);
  border: 1.5px solid rgba(249,115,22,0.35);
  border-radius: 14px;
  padding: 22px 28px;
  text-align: center;
  max-width: 340px;
  pointer-events: all;
  box-shadow: 0 8px 40px rgba(0,0,0,0.7);
}
`;

/* ── Componente ──────────────────────────────────────────────── */
export default function PdfEditor({ token }) {
  const [pdfList, setPdfList]     = useState([]);
  const [userIsAdmin, setUserIsAdmin] = useState(false);
  const [priceUsd, setPriceUsd]   = useState(25);
  const [selected, setSelected]   = useState(null);
  const [selectedPurchased, setSelectedPurchased] = useState(false);
  const [pages, setPages]         = useState([]);
  const [edits, setEdits]         = useState({});
  const [loading, setLoading]     = useState(false);
  const [uploading, setUploading] = useState(false);
  const [purchasing, setPurchasing] = useState(false);
  const [approving, setApproving] = useState(null); // filename en proceso
  const [msg, setMsg]             = useState('');
  const [downloading, setDownloading] = useState(false);
  const [thumbnails, setThumbnails] = useState({});

  const fileInputRef  = useRef(null);
  const thumbQueueRef = useRef(new Set());

  /* ── cargar lista ────────────────────────────────────────── */
  const loadList = useCallback(async () => {
    try {
      const r = await fetch(`${API}/pdfs`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await r.json();
      if (data.ok) {
        setPdfList(data.files || []);
        setUserIsAdmin(data.isAdmin || false);
        setPriceUsd(data.price_usd || 25);
      }
    } catch { /* ignore */ }
  }, [token]);

  useEffect(() => { loadList(); }, [loadList]);

  /* ── miniatura ───────────────────────────────────────────── */
  const loadThumbnail = useCallback(async (filename) => {
    if (thumbnails[filename] || thumbQueueRef.current.has(filename)) return;
    thumbQueueRef.current.add(filename);
    try {
      const r = await fetch(`${API}/pdfs/${encodeURIComponent(filename)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) return;
      const buffer = await r.arrayBuffer();
      const pdfDoc = await pdfjsLib.getDocument({ data: buffer }).promise;
      const page   = await pdfDoc.getPage(1);
      const vp     = page.getViewport({ scale: THUMB_SCALE });
      const canvas = document.createElement('canvas');
      canvas.width  = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      setThumbnails((prev) => ({ ...prev, [filename]: canvas.toDataURL('image/jpeg', 0.82) }));
    } catch { /* ignore */ } finally {
      thumbQueueRef.current.delete(filename);
    }
  }, [token, thumbnails]);

  useEffect(() => {
    pdfList.forEach((f) => loadThumbnail(f.name));
  }, [pdfList]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── abrir PDF ───────────────────────────────────────────── */
  const openPdf = useCallback(async (name, purchased) => {
    setLoading(true);
    setEdits({});
    setPages([]);
    setSelected(name);
    setSelectedPurchased(purchased);
    setMsg('');
    try {
      const r = await fetch(`${API}/pdfs/${encodeURIComponent(name)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw new Error('No se pudo cargar el PDF');
      const buffer = await r.arrayBuffer();

      const pdfDoc = await pdfjsLib.getDocument({ data: buffer }).promise;
      const totalPages = pdfDoc.numPages;
      // Si no está comprado: solo renderizar página 1
      const pagesToRender = purchased ? totalPages : 1;
      const pagesData = [];

      for (let pageNum = 1; pageNum <= pagesToRender; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const vp   = page.getViewport({ scale: SCALE });
        const canvas = document.createElement('canvas');
        canvas.width  = vp.width;
        canvas.height = vp.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;

        const textItems = [];
        if (purchased) {
          const tc = await page.getTextContent();
          tc.items
            .filter((it) => it.str && it.str.trim())
            .forEach((it, idx) => {
              const [cx, cy] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
              const fontSizeCanvas = Math.abs(it.transform[0]) * SCALE;
              textItems.push({
                idx, str: it.str, cx,
                cy: cy - fontSizeCanvas,
                widthCanvas:  Math.max(it.width * SCALE, 20),
                heightCanvas: fontSizeCanvas * 1.4,
                fontSizeCss:  fontSizeCanvas,
                pdfX: it.transform[4], pdfY: it.transform[5],
                pdfFontSize: Math.abs(it.transform[0]),
                pdfWidth: it.width,
              });
            });
        }

        pagesData.push({ canvas, textItems, viewport: vp, pageNum, totalPages });
      }
      setPages(pagesData);
    } catch (e) {
      setMsg('Error: ' + e.message);
    } finally {
      setLoading(false);
    }
  }, [token]);

  /* ── comprar acceso ──────────────────────────────────────── */
  const purchasePdf = useCallback(async () => {
    if (!selected || purchasing) return;
    setPurchasing(true);
    setMsg('');
    try {
      const r = await fetch(`${API}/pdfs/${encodeURIComponent(selected)}/purchase`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await r.json();
      if (data.ok) {
        setMsg(data.message || '✓ PDF desbloqueado');
        // Actualizar lista y reabrir el PDF con acceso completo
        await loadList();
        await openPdf(selected, true);
      } else {
        setMsg(data.message || 'Error al procesar la compra');
      }
    } catch (e) {
      setMsg('Error: ' + e.message);
    } finally {
      setPurchasing(false);
    }
  }, [selected, purchasing, token, loadList, openPdf]);

  /* ── subir PDF ───────────────────────────────────────────── */
  const handleUpload = useCallback(async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setMsg('');
    try {
      const fd = new FormData();
      fd.append('pdf', file);
      const r = await fetch(`${API}/pdfs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await r.json();
      if (data.ok) { setMsg(data.message || '✓ PDF subido correctamente'); loadList(); }
      else setMsg('Error: ' + data.message);
    } catch (e) {
      setMsg('Error al subir: ' + e.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }, [token, loadList]);

  /* ── eliminar PDF ────────────────────────────────────────── */
  const deletePdf = useCallback(async (name, label) => {
    if (!window.confirm(`¿Eliminar "${label || name.replace(/^\d+-/, '')}"?`)) return;
    await fetch(`${API}/pdfs/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (selected === name) { setSelected(null); setPages([]); }
    setThumbnails((prev) => { const n = { ...prev }; delete n[name]; return n; });
    loadList();
  }, [token, selected, loadList]);

  /* ── aprobar PDF pendiente ───────────────────────────────── */
  const approvePdf = useCallback(async (name) => {
    setApproving(name);
    setMsg('');
    try {
      const r = await fetch(`${API}/pdfs/${encodeURIComponent(name)}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await r.json();
      setMsg(data.message || (data.ok ? '✓ PDF aprobado' : 'Error al aprobar'));
      if (data.ok) loadList();
    } catch (e) {
      setMsg('Error: ' + e.message);
    } finally {
      setApproving(null);
    }
  }, [token, loadList]);

  /* ── editar texto ────────────────────────────────────────── */
  const handleEdit = useCallback((pIdx, iIdx, value) => {
    setEdits((prev) => ({ ...prev, [`${pIdx}:${iIdx}`]: value }));
  }, []);

  /* ── descargar PDF modificado ────────────────────────────── */
  const downloadModified = useCallback(async () => {
    if (!selected || !pages.length) return;
    setDownloading(true);
    setMsg('Generando PDF…');
    try {
      const r = await fetch(`${API}/pdfs/${encodeURIComponent(selected)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const buffer = await r.arrayBuffer();
      const pdfDoc = await PDFDocument.load(buffer);
      const font   = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pdfPages = pdfDoc.getPages();

      for (const [key, newText] of Object.entries(edits)) {
        const [pIdx, iIdx] = key.split(':').map(Number);
        const pageData = pages[pIdx];
        if (!pageData) continue;
        const item = pageData.textItems[iIdx];
        if (!item || newText === item.str) continue;
        const pdfPage = pdfPages[pIdx];
        const { pdfX, pdfY, pdfFontSize, pdfWidth } = item;
        const newWidth = Math.max(pdfWidth, font.widthOfTextAtSize(newText, pdfFontSize));
        pdfPage.drawRectangle({ x: pdfX - 1, y: pdfY - pdfFontSize * 0.25, width: newWidth + 4, height: pdfFontSize * 1.4, color: rgb(1, 1, 1) });
        pdfPage.drawText(newText, { x: pdfX, y: pdfY, size: pdfFontSize, font, color: rgb(0, 0, 0) });
      }

      const bytes = await pdfDoc.save();
      const blob  = new Blob([bytes], { type: 'application/pdf' });
      const url   = URL.createObjectURL(blob);
      const a     = document.createElement('a');
      a.href = url; a.download = selected.replace(/^\d+-/, ''); a.click();
      URL.revokeObjectURL(url);
      setMsg('✓ PDF descargado');
    } catch (e) {
      setMsg('Error al generar PDF: ' + e.message);
    } finally {
      setDownloading(false);
    }
  }, [selected, token, pages, edits]);

  const editCount = Object.entries(edits).filter(([k, v]) => {
    const [pIdx, iIdx] = k.split(':').map(Number);
    return pages[pIdx]?.textItems[iIdx]?.str !== v;
  }).length;

  /* ── render ──────────────────────────────────────────────── */
  return (
    <>
      <style>{css}</style>

      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 500 }}>

        {/* ── Tira horizontal de miniaturas ────────────────── */}
        <div className="pdf-strip">

          {/* Botón subir — todos los usuarios */}
          <div
            className="pdf-strip-upload-btn"
            onClick={() => fileInputRef.current?.click()}
            title={userIsAdmin ? 'Subir nuevo PDF' : 'Subir PDF y ganar bono 💰'}
            style={!userIsAdmin ? { borderColor: 'rgba(250,204,21,0.4)', color: 'rgba(250,204,21,0.75)' } : {}}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            {uploading ? 'Subiendo…' : userIsAdmin ? '+ Subir PDF' : '+ Subir y ganar bono'}
          </div>
          <input ref={fileInputRef} type="file" accept="application/pdf" style={{ display: 'none' }} onChange={handleUpload} />

          {/* Cards de PDFs */}
          {pdfList.map((f) => {
            const display   = f.name.replace(/^\d+-/, '');
            const isPending = f.status === 'pending';
            const isOpen    = selected === f.name;
            const thumbSrc  = thumbnails[f.name];
            const purchased = f.purchased;
            const isApprov  = approving === f.name;

            return (
              <div
                key={f.name}
                className={`pdf-strip-card${isOpen && !isPending ? ' active' : ''}${!purchased && !isPending ? ' locked' : ''}`}
                onClick={() => !isPending && openPdf(f.name, purchased)}
                title={isPending ? `Pendiente de aprobación: ${display}` : purchased ? display : `${display} — $${priceUsd} para desbloquear`}
                style={isPending ? { borderColor: 'rgba(250,204,21,0.45)', cursor: 'default', opacity: 0.9 } : {}}
              >
                {/* Badge pendiente */}
                {isPending && (
                  <div style={{
                    position: 'absolute', top: 5, left: 5, zIndex: 2,
                    background: 'rgba(234,179,8,0.9)', color: '#000',
                    fontSize: 9, fontWeight: 800, padding: '2px 5px',
                    borderRadius: 4, letterSpacing: 0.3, lineHeight: 1,
                  }}>PENDIENTE</div>
                )}

                {thumbSrc ? (
                  <img src={thumbSrc} alt={display} className="pdf-strip-img" draggable={false} style={isPending ? { filter: 'grayscale(0.4)' } : {}} />
                ) : (
                  <div className="pdf-strip-placeholder">
                    <svg width="22" height="26" viewBox="0 0 22 26" fill="none">
                      <rect x="0.5" y="0.5" width="21" height="25" rx="2.5" stroke="rgba(255,255,255,0.15)"/>
                      <line x1="5" y1="9"  x2="17" y2="9"  stroke="rgba(255,255,255,0.15)" strokeWidth="1.5" strokeLinecap="round"/>
                      <line x1="5" y1="13" x2="17" y2="13" stroke="rgba(255,255,255,0.15)" strokeWidth="1.5" strokeLinecap="round"/>
                      <line x1="5" y1="17" x2="13" y2="17" stroke="rgba(255,255,255,0.15)" strokeWidth="1.5" strokeLinecap="round"/>
                    </svg>
                  </div>
                )}

                <div className="pdf-strip-footer">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="pdf-strip-name">{display}</div>
                    <div className="pdf-strip-size">{fmtSize(f.size)}</div>
                  </div>
                  {userIsAdmin && !isPending && (
                    <button className="pdf-strip-del" onClick={(e) => { e.stopPropagation(); deletePdf(f.name, display); }} title="Eliminar">✕</button>
                  )}
                </div>

                {/* Botones aprobar/rechazar para admin en pendientes */}
                {userIsAdmin && isPending && (
                  <div style={{ display: 'flex', gap: 4, padding: '0 6px 7px', pointerEvents: 'all' }} onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => approvePdf(f.name)}
                      disabled={isApprov}
                      style={{
                        flex: 1, fontSize: 10, fontWeight: 700, padding: '4px 0',
                        background: isApprov ? 'rgba(74,222,128,0.1)' : 'rgba(74,222,128,0.15)',
                        border: '1px solid rgba(74,222,128,0.4)', borderRadius: 5,
                        color: '#4ade80', cursor: 'pointer', lineHeight: 1,
                      }}
                      title="Aprobar y publicar"
                    >
                      {isApprov ? '…' : '✓ Aprobar'}
                    </button>
                    <button
                      onClick={() => deletePdf(f.name, display)}
                      disabled={isApprov}
                      style={{
                        flex: 1, fontSize: 10, fontWeight: 700, padding: '4px 0',
                        background: 'rgba(248,113,113,0.1)',
                        border: '1px solid rgba(248,113,113,0.35)', borderRadius: 5,
                        color: '#f87171', cursor: 'pointer', lineHeight: 1,
                      }}
                      title="Rechazar y eliminar"
                    >
                      ✕ Rechazar
                    </button>
                  </div>
                )}
              </div>
            );
          })}

          {pdfList.filter(f => f.status !== 'pending').length === 0 && pdfList.filter(f => f.status === 'pending').length === 0 && (
            <div style={{ fontSize: 12, color: 'rgba(229,231,235,0.35)', alignSelf: 'center', paddingLeft: 4 }}>
              {userIsAdmin ? 'No hay PDFs. Sube el primero →' : 'No hay PDFs disponibles aún.'}
            </div>
          )}
        </div>

        {/* Mensaje de estado */}
        {msg && (
          <div style={{
            fontSize: 12,
            color: msg.startsWith('✓') ? '#4ade80' : '#f87171',
            padding: '6px 14px',
            background: msg.startsWith('✓') ? 'rgba(74,222,128,0.08)' : 'rgba(248,113,113,0.08)',
            borderBottom: '1px solid rgba(255,255,255,0.05)',
          }}>
            {msg}
          </div>
        )}

        {/* ── Área del editor ──────────────────────────────── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'row', overflow: 'hidden', background: 'rgba(0,0,0,0.2)' }}>

          {/* Columna PDF */}
          <div style={{ flex: 1, overflow: 'auto', padding: 16, minWidth: 0 }}>

            {/* Placeholder sin selección */}
            {!selected && !loading && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: 400, color: 'rgba(229,231,235,0.35)', gap: 12 }}>
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                  <line x1="16" y1="13" x2="8" y2="13"/>
                  <line x1="16" y1="17" x2="8" y2="17"/>
                  <polyline points="10 9 9 9 8 9"/>
                </svg>
                <div style={{ fontSize: 14 }}>Selecciona un PDF para ver la vista previa</div>
              </div>
            )}

            {/* Cargando */}
            {loading && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 300, color: 'rgba(229,231,235,0.5)', fontSize: 14 }}>
                Cargando PDF…
              </div>
            )}

            {/* Barra de acciones (modo comprado) */}
            {selected && !loading && pages.length > 0 && selectedPurchased && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'rgba(229,231,235,0.8)', flex: 1 }}>
                  {selected.replace(/^\d+-/, '')}
                  <span style={{ fontSize: 11, color: 'rgba(229,231,235,0.4)', marginLeft: 8 }}>
                    {pages[0]?.totalPages} {pages[0]?.totalPages === 1 ? 'página' : 'páginas'}
                  </span>
                  {editCount > 0 && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: '#f97316', background: 'rgba(249,115,22,0.15)', padding: '2px 8px', borderRadius: 10 }}>
                      {editCount} {editCount === 1 ? 'cambio' : 'cambios'}
                    </span>
                  )}
                </div>
                <button className="cs-btn" onClick={() => { setEdits({}); setMsg('Cambios descartados'); }} style={{ fontSize: 12 }}>
                  Descartar
                </button>
                <button className="cs-btn cs-btn-primary" onClick={downloadModified} disabled={downloading} style={{ fontSize: 12 }}>
                  {downloading ? 'Generando…' : '⬇ Descargar PDF'}
                </button>
              </div>
            )}

            {/* Páginas del PDF */}
            {pages.length > 0 && (
              <div style={{ display: 'inline-block', minWidth: '100%' }}>
                {pages.map((page, pIdx) => (
                  <div key={pIdx} style={{ marginBottom: selectedPurchased ? 24 : 0 }}>
                    {selectedPurchased && pages[0]?.totalPages > 1 && (
                      <div style={{ fontSize: 11, color: 'rgba(229,231,235,0.4)', marginBottom: 6 }}>
                        Página {page.pageNum} / {page.totalPages}
                      </div>
                    )}
                    <div style={{ position: 'relative', display: 'inline-block', boxShadow: '0 4px 32px rgba(0,0,0,0.5)', borderRadius: 4, overflow: 'hidden', lineHeight: 0 }}>
                      <canvas
                        ref={(el) => {
                          if (!el) return;
                          el.width  = page.canvas.width;
                          el.height = page.canvas.height;
                          el.getContext('2d').drawImage(page.canvas, 0, 0);
                        }}
                        style={{ display: 'block', maxWidth: '100%' }}
                      />
                      {selectedPurchased && (
                        <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                          {page.textItems.map((item) => {
                            const key       = `${pIdx}:${item.idx}`;
                            const editedVal = edits[key] ?? item.str;
                            const changed   = editedVal !== item.str;
                            return (
                              <input
                                key={item.idx}
                                type="text"
                                value={editedVal}
                                onChange={(e) => handleEdit(pIdx, item.idx, e.target.value)}
                                style={{
                                  position: 'absolute', left: item.cx + 'px', top: item.cy + 'px',
                                  width: Math.max(item.widthCanvas, 30) + 'px', height: item.heightCanvas + 'px',
                                  fontSize: item.fontSizeCss + 'px', lineHeight: 1, fontFamily: 'sans-serif',
                                  padding: 0, margin: 0,
                                  background: changed ? 'rgba(249,115,22,0.15)' : 'transparent',
                                  border:     changed ? '1px solid rgba(249,115,22,0.6)' : '1px solid transparent',
                                  color:      changed ? '#f97316' : 'transparent',
                                  outline: 'none', cursor: 'text', boxSizing: 'border-box',
                                  pointerEvents: 'all', borderRadius: 2,
                                  transition: 'background 0.1s, border 0.1s, color 0.1s',
                                  zIndex: 1, overflow: 'hidden', whiteSpace: 'nowrap',
                                }}
                                onFocus={(e) => {
                                  e.target.style.background = 'rgba(249,115,22,0.25)';
                                  e.target.style.border     = '1.5px solid rgba(249,115,22,0.9)';
                                  e.target.style.color      = '#fff'; e.target.style.zIndex = '10';
                                  e.target.style.width = 'auto';
                                  e.target.style.minWidth = Math.max(item.widthCanvas, 30) + 'px';
                                }}
                                onBlur={(e) => {
                                  const v = edits[key] ?? item.str;
                                  const ch = v !== item.str;
                                  e.target.style.background = ch ? 'rgba(249,115,22,0.15)' : 'transparent';
                                  e.target.style.border     = ch ? '1px solid rgba(249,115,22,0.6)' : '1px solid transparent';
                                  e.target.style.color      = ch ? '#f97316' : 'transparent';
                                  e.target.style.zIndex = '1';
                                  e.target.style.width = Math.max(item.widthCanvas, 30) + 'px';
                                  e.target.style.minWidth = '';
                                }}
                                onMouseEnter={(e) => {
                                  const v = edits[key] ?? item.str;
                                  if (v === item.str) {
                                    e.target.style.background = 'rgba(255,255,255,0.08)';
                                    e.target.style.border     = '1px dashed rgba(249,115,22,0.35)';
                                    e.target.style.color      = 'rgba(255,255,255,0.6)';
                                  }
                                }}
                                onMouseLeave={(e) => {
                                  const v = edits[key] ?? item.str;
                                  const ch = v !== item.str;
                                  if (!e.target.matches(':focus')) {
                                    e.target.style.background = ch ? 'rgba(249,115,22,0.15)' : 'transparent';
                                    e.target.style.border     = ch ? '1px solid rgba(249,115,22,0.6)' : '1px solid transparent';
                                    e.target.style.color      = ch ? '#f97316' : 'transparent';
                                  }
                                }}
                                title={item.str}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── Panel de desbloqueo (derecha, solo si no comprado) ── */}
          {selected && !loading && !selectedPurchased && (
            <div style={{
              width: 270,
              flexShrink: 0,
              borderLeft: '1px solid rgba(255,255,255,0.07)',
              background: 'rgba(10,10,14,0.6)',
              display: 'flex',
              flexDirection: 'column',
              padding: '32px 20px 24px',
              gap: 0,
            }}>
              {/* Ícono candado */}
              <div style={{ textAlign: 'center', marginBottom: 18 }}>
                <div style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 64, height: 64, borderRadius: '50%',
                  background: 'rgba(249,115,22,0.12)',
                  border: '2px solid rgba(249,115,22,0.3)',
                  fontSize: 28,
                }}>🔒</div>
              </div>

              {/* Nombre del PDF */}
              <div style={{ fontSize: 14, fontWeight: 700, color: '#fff', textAlign: 'center', marginBottom: 8, wordBreak: 'break-word' }}>
                {selected.replace(/^\d+-/, '').replace(/\.[^.]+$/, '')}
              </div>

              {/* Separador */}
              <div style={{ height: 1, background: 'rgba(255,255,255,0.07)', margin: '14px 0' }} />

              {/* Qué incluye */}
              <div style={{ fontSize: 12, color: 'rgba(229,231,235,0.55)', marginBottom: 4, fontWeight: 600, letterSpacing: 0.3, textTransform: 'uppercase' }}>
                Al desbloquear obtienes:
              </div>
              {[
                '✓  Acceso a todas las páginas',
                '✓  Edición de texto en el PDF',
                '✓  Descarga del PDF editado',
                '✓  Acceso permanente',
              ].map((line) => (
                <div key={line} style={{ fontSize: 12.5, color: 'rgba(229,231,235,0.8)', padding: '5px 0', lineHeight: 1.4 }}>{line}</div>
              ))}

              {/* Separador */}
              <div style={{ height: 1, background: 'rgba(255,255,255,0.07)', margin: '16px 0' }} />

              {/* Precio */}
              <div style={{ textAlign: 'center', marginBottom: 18 }}>
                <div style={{ fontSize: 11, color: 'rgba(229,231,235,0.4)', marginBottom: 4 }}>Precio de acceso</div>
                <div style={{ fontSize: 34, fontWeight: 800, color: '#f97316', lineHeight: 1 }}>
                  ${priceUsd} <span style={{ fontSize: 16, fontWeight: 600, color: 'rgba(249,115,22,0.7)' }}>USD</span>
                </div>
                <div style={{ fontSize: 11, color: 'rgba(229,231,235,0.35)', marginTop: 4 }}>Se descuenta de tu balance</div>
              </div>

              {/* Botón comprar */}
              <button
                className="cs-btn cs-btn-primary"
                style={{ width: '100%', fontSize: 15, padding: '13px 0', borderRadius: 10, fontWeight: 800, letterSpacing: 0.2 }}
                onClick={purchasePdf}
                disabled={purchasing}
              >
                {purchasing ? 'Procesando…' : `🔓 Desbloquear por $${priceUsd}`}
              </button>

              {/* Vista previa nota */}
              <div style={{ fontSize: 11, color: 'rgba(229,231,235,0.35)', textAlign: 'center', marginTop: 12, lineHeight: 1.5 }}>
                Estás viendo la página 1 de vista previa gratuita.
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
