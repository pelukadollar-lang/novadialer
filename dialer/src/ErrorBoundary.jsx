import React from 'react';

/* Evita la pantalla en blanco: si un componente falla, se muestra un aviso con botón para recargar. */
export default class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error, info) { try { console.error('UI error:', error, info?.componentStack); } catch {} }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#04070b', color: '#fff', fontFamily: 'system-ui, sans-serif', padding: 24, textAlign: 'center' }}>
        <div style={{ maxWidth: 360 }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Algo salió mal</h2>
          <p style={{ margin: '0 0 18px', opacity: 0.7, fontSize: 14, lineHeight: 1.5 }}>La pantalla tuvo un error inesperado. Tus datos y tu saldo están a salvo.</p>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: '11px 22px', borderRadius: 999, border: '1px solid rgba(94,234,212,0.6)', background: 'rgba(94,234,212,0.14)', color: '#eafff8', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>Recargar</button>
        </div>
      </div>
    );
  }
}
