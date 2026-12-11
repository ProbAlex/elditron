// Opens the preview page offscreen, waits for it to settle, saves a screenshot and quits.
// Defaults: shots/main.png. Optional environment variables for other states:
//   SHOOT_QUERY  query string for the preview page, e.g. "game=running" or "nosave"
//   SHOOT_JS     JavaScript to run in the page before the capture, e.g. clicking a button
//   SHOOT_OUT    file name inside shots/, default "main.png"
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const query = process.env.SHOOT_QUERY || '';
const script = process.env.SHOOT_JS || '';
const outName = process.env.SHOOT_OUT || 'main.png';

// No GPU in this environment. Software rendering is enough to capture the page.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('use-angle', 'swiftshader');

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: { offscreen: true, paintWhenInitiallyHidden: true },
  });
  try {
    // An offscreen window without an explicit size captures as 1x1.
    win.setContentSize(1200, 800);
    await win.loadFile(path.join(root, 'build', 'preview', 'preview.html'), query ? { query: Object.fromEntries(new URLSearchParams(query)) } : {});
    await settle(800);
    if (script) {
      await win.webContents.executeJavaScript(script);
      await settle(400);
    }
    win.webContents.invalidate();
    const image = await win.webContents.capturePage();
    const dir = path.join(root, 'shots');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, outName), image.toPNG());
    console.log(path.join(dir, outName));
  } catch (err) {
    console.error(err);
    app.exitCode = 1;
  }
  app.quit();
});
