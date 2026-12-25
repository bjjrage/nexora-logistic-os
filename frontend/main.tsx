import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import Privacidad from "./Privacidad";
import {reportClientError,sourcePosition} from './diagnostics';
window.addEventListener('error',event=>reportClientError('UI_ERROR','window',undefined,sourcePosition(event.error instanceof Error?event.error.stack:undefined)));
window.addEventListener('unhandledrejection',event=>reportClientError('UNHANDLED_REJECTION','window',undefined,sourcePosition(event.reason instanceof Error?event.reason.stack:undefined)));
import "./fonts.css";
import "./styles.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("No se encontró el elemento raíz de la aplicación.");
}

function Root() {
  const [showPrivacy, setShowPrivacy] = useState(window.location.hash === '#privacidad');
  useEffect(() => {
    const update = () => setShowPrivacy(window.location.hash === '#privacidad');
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  if (showPrivacy) return <Privacidad />;
  return (
    <>
      <App />
      <footer style={{ position: 'fixed', bottom: 0, width: '100%', background: '#f8f8f8', padding: '8px', textAlign: 'center', fontSize: '14px', zIndex: 1000 }}>
        <a href="#privacidad">Política de privacidad</a>
      </footer>
    </>
  );
}

createRoot(rootElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
