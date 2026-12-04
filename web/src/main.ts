// Entry: theme, routes, the websocket, the shell. Task B registers its views (tv / night / accounts) with
// registerRoute() and the desktop TV rail with setTvRail().
import './app.css';
import { registerRoute } from './router';
import { mountShell } from './shell';
import { initTheme } from './theme';
import { browseView } from './views/browse';
import { homeView } from './views/home';
import { itemView } from './views/item';
import { registerPlaceholders } from './views/placeholders';
import { searchView } from './views/search';
import { trailerView } from './views/trailer';
import { connect } from './ws';

initTheme();
registerRoute('', homeView);
registerRoute('browse', browseView);
registerRoute('item', itemView);
registerRoute('trailer', trailerView);
registerRoute('search', searchView);
registerPlaceholders();
connect();
mountShell(document.getElementById('app')!);
