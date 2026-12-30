import { app, BrowserWindow, dialog, safeStorage } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Store } from './db'
import { Secrets } from './secrets'
import { profile } from './profile'
import { register } from './ipc'

if (process.platform !== 'win32') process.umask(0o077)
app.setName('NwkBox')
app
  .whenReady()
  .then(async () => {
    const { root, portable } = profile()
    if (!app.requestSingleInstanceLock()) {
      app.quit()
      return
    }
    const db = new Store(root)
    const secrets = new Secrets(root, portable, safeStorage)
    const win = new BrowserWindow({
      icon: join(__dirname, 'icon.png'),
      width: 1220,
      height: 810,
      minWidth: 680,
      minHeight: 500,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        partition: 'nwkbox',
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
      },
    })
    const contents = win.webContents
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    contents.session.setPermissionCheckHandler(() => false)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-redirect', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
    app.on('second-instance', () => {
      if (win.isMinimized()) win.restore()
      win.focus()
    })
    const entry = pathToFileURL(join(__dirname, 'renderer', 'index.html')).href
    const { canClose, stop } = register(win, entry, db, secrets, portable)
    win.on('close', (event) => {
      if (!canClose()) event.preventDefault()
    })
    // app.quit() may be cancelled by the window. Keep other chats running if the user stays.
    win.once('closed', stop)
    app.once('will-quit', () => db.close())
    win.once('ready-to-show', () => win.show())
    await win.loadURL(entry)
  })
  .catch(() => {
    dialog.showErrorBox('NwkBox', 'Could not open profile / Не удалось открыть профиль')
    app.exit(1)
  })
app.on('window-all-closed', () => app.quit())
