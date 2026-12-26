// The person allows or denies an action. No window to ask in = denied.
module.exports = async function confirm(message, detail) {
  try {
    const { dialog, BrowserWindow } = require('electron');
    const opts = { type: 'warning', message, detail, buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0, noLink: true };
    const win = BrowserWindow.getAllWindows()[0];
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return r.response === 1;
  } catch { return false; }
};
