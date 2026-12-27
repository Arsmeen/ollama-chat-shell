// The person allows or denies an action. No window to ask in = denied.
// "Approve all future" works like auto_approve and lasts, like folder access, with chat_history.
const fs = require('fs');
const path = require('path');

const flag = () => path.join(path.dirname(process.env.SOULCHAT_IMAGES || path.resolve('chat_history', 'images')), 'approve-all.on');
const approvedAll = () => fs.existsSync(flag());
const reset = () => fs.rmSync(flag(), { force: true });

// once = this action is always asked about, no "approve all"
async function confirm(message, detail, { once = false } = {}) {
  if (!once && approvedAll()) return true;
  try {
    const { dialog, BrowserWindow } = require('electron');
    const buttons = once ? ['Deny', 'Allow'] : ['Deny', 'Allow', 'Approve all future'];
    const opts = { type: 'warning', message, detail, buttons, defaultId: 0, cancelId: 0, noLink: true };
    const win = BrowserWindow.getAllWindows()[0];
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (r.response === 2) {
      fs.mkdirSync(path.dirname(flag()), { recursive: true });
      fs.writeFileSync(flag(), new Date().toISOString() + '\n');
    }
    return r.response > 0;
  } catch (e) { console.warn('[confirm]', e.message); return false; }
}

module.exports = Object.assign(confirm, { approvedAll, reset });
