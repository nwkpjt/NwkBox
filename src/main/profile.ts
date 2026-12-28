import { app, dialog } from 'electron'
import { accessSync, constants, existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

function portableDirectory() {
  const executable = app.getPath('exe')
  const marker = join(dirname(executable), 'nwkbox.portable')
  if (existsSync(marker) && lstatSync(marker).isFile()) return dirname(executable)
  if (process.platform !== 'win32' || !app.isPackaged) return
  const wrapper = process.env.PORTABLE_EXECUTABLE_FILE
  const folder = process.env.PORTABLE_EXECUTABLE_DIR
  if (!wrapper && !folder) return
  if (
    wrapper &&
    folder &&
    isAbsolute(wrapper) &&
    !wrapper.startsWith('\\\\') &&
    dirname(wrapper) === folder &&
    /\.exe$/i.test(wrapper) &&
    lstatSync(wrapper).isFile() &&
    realpathSync(dirname(wrapper)) === realpathSync(folder)
  ) {
    // A launcher path supplied through the environment needs approval before any writes.
    const target = join(folder, 'NwkBoxData')
    if (
      dialog.showMessageBoxSync({
        type: 'question',
        buttons: ['Use folder / Использовать', 'Cancel / Отмена'],
        cancelId: 1,
        message: 'Portable profile / Переносимый профиль',
        detail: target,
      }) === 0
    )
      return folder
  }
  throw new Error('Portable location rejected')
}
export function profile() {
  const portableRoot = portableDirectory()
  let root = portableRoot ? join(portableRoot, 'NwkBoxData') : app.getPath('userData')
  while (true) {
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      if (!lstatSync(root).isDirectory()) throw new Error()
      accessSync(root, constants.R_OK | constants.W_OK)
      app.setPath('userData', root)
      app.setPath('sessionData', root)
      return { root, portable: !!portableRoot }
    } catch {
      dialog.showErrorBox(
        'NwkBox',
        'Choose a writable profile folder / Выберите доступный для записи каталог профиля',
      )
      const selected = dialog.showOpenDialogSync({ properties: ['openDirectory', 'createDirectory'] })
      if (!selected) throw new Error('Cancelled')
      root = resolve(selected[0], 'NwkBoxData')
    }
  }
}
