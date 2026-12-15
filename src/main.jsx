import {initializeNative} from './native/bootstrap';
import {isNative} from './native/runtime';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import './churp.css';
import './compact-conversations.css';
const root=createRoot(document.getElementById('root'));
if(!isNative()&&/^\/admin(?:\/(?:users|trees|tickets|safety))?\/?$/.test(location.pathname)){
  import('./AdminOverview').then(({default:AdminOverview})=>root.render(<AdminOverview/>));
}else{
  initializeNative().catch(()=>{}).finally(()=>root.render(<App/>));
}
if (!isNative()&&'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).catch(() => {});
