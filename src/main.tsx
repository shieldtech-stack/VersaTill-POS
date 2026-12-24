import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import CustomerDisplay from './components/CustomerDisplay';
import './index.css';

const isCustomerDisplay =
  new URLSearchParams(window.location.search).get('display') === 'customer';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isCustomerDisplay ? <CustomerDisplay /> : <App />}
  </React.StrictMode>
);