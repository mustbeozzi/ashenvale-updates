// ===== Grimpyre server starter (the dedicated server runs this file as server/server.js) =====
// This file stays the same from now on. The dedicated server restarts the server whenever its server folder changes,
// so everything that can change comes with the game files instead (game/srv: the server code, the game server, its
// packages) and is put live only when a System update countdown ends: players keep playing until then, and the server
// restarts on the new version once everyone has been logged out.
// It runs the server code of the live game version (DATA/game-live/srv/server.js); the fixed copy in this folder
// (real/server.js) only when the live game version has none yet (the very first start) or it cannot be loaded.
'use strict';
const fs = require('fs'), path = require('path');
global.GRIMPYRE_SUPERVISED = true;            // restarted by the dedicated server (scheduled restarts, new versions)
global.GRIMPYRE_SERVER_DIR = __dirname;       // the server folder: its packages (node_modules) for any copy of the code
const dataDir = process.argv[3] || '';
const live = dataDir ? path.join(dataDir, 'game-live', 'srv', 'server.js') : '';
const pinned = path.join(__dirname, 'real', 'server.js');
let S = null;
if (live && fs.existsSync(live)) {
  try { S = require(live); console.log('Server code: the live game version (' + live + ')'); }
  catch (e) { console.log('Server code of the live game version could not be loaded (' + (e && e.message) + '): using the fixed copy'); S = null; }
}
if (!S) { S = require(pinned); console.log('Server code: the fixed copy (' + pinned + ')'); }
S.main();
