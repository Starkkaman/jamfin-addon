// Entry: theme, routes, the websocket, the shell, the desktop TV rail.
import './app.css';
import { registerRoute } from './router';
import { mountShell, setTvRail } from './shell';
import { initTheme } from './theme';
import { browseView } from './views/browse';
import { accountsView } from './views/accounts';
import { homeView } from './views/home';
import { itemView } from './views/item';
import { nightView } from './views/night';
import { searchView } from './views/search';
import { trailerView } from './views/trailer';
import { tvView } from './views/tv';
import { tvRail } from './tvrail';
import { connect } from './ws';

initTheme();
registerRoute('', homeView);
registerRoute('browse', browseView);
registerRoute('item', itemView);
registerRoute('trailer', trailerView);
registerRoute('search', searchView);
registerRoute('tv', tvView);
registerRoute('night', nightView);
registerRoute('accounts', accountsView);
connect();
mountShell(document.getElementById('app')!);
setTvRail(tvRail);
