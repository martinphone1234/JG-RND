// Desktop app: wraps the built web app (dist/) in Electron so Web MIDI (SysEx), WebUSB
// (DFU firmware flasher) and IndexedDB work exactly as in Chrome, on Windows, macOS and Linux.
//
// The app is served from a custom app://rnd-editor/ origin (not file://) so it is a secure context
// (needed for Web MIDI / WebUSB), fetch() of public/firmware/*.json works, and the library's
// IndexedDB / localStorage keep one stable origin between launches.

const { app, BrowserWindow, dialog, Menu, net, protocol, session, shell } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SCHEME = "app";
const HOST = "rnd-editor";
const DIST_DIR = path.join(__dirname, "..", "dist");

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

// One window only; a second launch focuses the first
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;

function serveDist() {
  protocol.handle(SCHEME, (request) => {
    const { pathname } = new URL(request.url);
    const relative = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
    const filePath = path.normalize(path.join(DIST_DIR, relative));
    // Never serve anything outside dist/
    if (!filePath.startsWith(DIST_DIR + path.sep)) {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });
}

// The STM32 boot mode ("DFU in FS Mode"). Other STMicroelectronics devices, which many instruments
// are, must never be offered to the flasher.
const isDfuDevice = (device) => device.vendorId === 0x0483 && device.productId === 0xdf11;

function setUpPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(["midi", "midiSysex", "usb"]);

  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_webContents, permission) => allowed.has(permission));
  ses.setDevicePermissionHandler((details) => details.deviceType === "usb");

  // Electron has no device chooser like Chrome's: take the one device in boot mode, never guess
  ses.on("select-usb-device", (event, details, callback) => {
    event.preventDefault();
    const devices = details.deviceList.filter(isDfuDevice);
    if (devices.length === 1) return callback(devices[0].deviceId);
    callback();
    dialog.showMessageBox(mainWindow, {
      type: "warning",
      message: devices.length ? "More than one device is in boot mode" : "No RND in boot mode found",
      detail: devices.length
        ? "Unplug the others, so that only the RND is connected in boot mode, then click CONNECT again."
        : "Hold the RND's BOOT button while plugging it in, then click CONNECT again.",
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1920,
    height: 1080,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#18182a",
    title: "RND Editor",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow.maximize();

  // Links (Cyma Forma updater, GitHub releases) open in the system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== `${SCHEME}://${HOST}`) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });

  // The page refuses to be closed or reloaded while it updates the RND's firmware (FirmwareModal.svelte)
  let explaining = false;
  mainWindow.webContents.on("will-prevent-unload", async () => {
    if (explaining) return;
    explaining = true;
    await dialog.showMessageBox(mainWindow, {
      type: "warning",
      message: "The RND's firmware is being updated",
      detail:
        "Closing or reloading the app now could leave the RND not starting. Wait until the update is complete.\n\n" +
        "If it has clearly stopped moving, unplug the RND. You can then close the app, and start the update again.",
    });
    explaining = false;
  });

  mainWindow.loadURL(`${SCHEME}://${HOST}/index.html`);
  mainWindow.on("closed", () => (mainWindow = null));
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

// Runs a copy of the uninstaller, as it moves the app it came in to the Trash
async function uninstall() {
  const name = "Uninstall RND Editor.app";
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rnd-editor-")), name);
  fs.cpSync(path.join(process.resourcesPath, name), copy, { recursive: true, verbatimSymlinks: true });
  const error = await shell.openPath(copy);
  if (error) dialog.showErrorBox("The uninstaller could not be opened", error);
}

function macMenu() {
  return Menu.buildFromTemplate([
    {
      role: "appMenu",
      submenu: [
        { role: "about" },
        ...(app.isPackaged ? [{ label: "Uninstall RND Editor…", click: uninstall }] : []),
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ]);
}

app.whenReady().then(() => {
  // No menu bar on Windows / Linux (copy / paste in text fields still work); on macOS the menu
  // is what provides Cmd+C / Cmd+V
  Menu.setApplicationMenu(process.platform === "darwin" ? macMenu() : null);
  serveDist();
  setUpPermissions();
  createWindow();
});

// Also on macOS: an open app would keep hold of the RND
app.on("window-all-closed", () => app.quit());
