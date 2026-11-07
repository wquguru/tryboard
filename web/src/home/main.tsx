import { StrictMode } from 'react';
import '../ui/tailwind.css';
// views/ brings its own styles; home.css flattens their backgrounds to the stage grey.
import '../views/views.css';
import './home.css';
import { App } from './App';
import { t } from '../i18n';
import { mountPage } from '../ui/mount';

document.title = t('ESP32 Simulator Online · Run Real Firmware Free | TryBoard');

mountPage(
  <StrictMode>
    <App />
  </StrictMode>,
);
