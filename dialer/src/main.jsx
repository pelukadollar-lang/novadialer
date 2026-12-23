import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './ErrorBoundary';
import './index.css';
import './Dashboard.css';
import './Dashboard.motion.css';
import './Dashboard.tech.css';
import './Dashboard.phone.css';
import './Dashboard.stage.css';
import './Dashboard.pages.css';
import './Dashboard.insights.css';
import './Dashboard.devices.css';
import './Dashboard.nova.css';
import './Dashboard.console.css';
import './Dashboard.dash.css';
import './Dashboard.perf.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary><App /></ErrorBoundary>
  </React.StrictMode>
);
