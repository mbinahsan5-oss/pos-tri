const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    title: 'Trivox POS — Commercial Multi-Shop Edition',
    backgroundColor: '#F4F6F9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const isDev = process.env.NODE_ENV === 'development' || process.env.ELECTRON_DEV === '1';
  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

const PLACEHOLDER_NAMES = new Set([
  '',
  'default system printer',
  'system default printer',
  'epson-tm-t88v',
  'xprinter-kot-80',
  'xprinter-pack-80',
  'kot-80',
  'kitchen_thermal_80',
  'pos-80',
]);
const VIRTUAL_RE = /microsoft print to pdf|onenote|xps document writer|fax|save as pdf|cups-pdf/i;

async function tryRawOsEscPosPrint(printerName, connectionType, base64Bytes) {
  if (!base64Bytes) return { ok: false };
  const rawBuffer = Buffer.from(base64Bytes, 'base64');
  const requested = (printerName || '').trim();
  const isGeneric = PLACEHOLDER_NAMES.has(requested.toLowerCase());

  if (process.platform === 'linux') {
    const devCandidates = [];
    if (requested.startsWith('/dev/')) devCandidates.push(requested);
    if (connectionType === 'usb') {
      devCandidates.push('/dev/usb/lp0', '/dev/usb/lp1', '/dev/ttyACM0', '/dev/ttyUSB0');
    }
    for (const devPath of devCandidates) {
      try {
        if (fs.existsSync(devPath)) {
          fs.writeFileSync(devPath, rawBuffer);
          return { ok: true, target: devPath };
        }
      } catch {
        // Continue trying queues
      }
    }
  }

  let matchedName = '';
  if (mainWindow) {
    try {
      const list = await mainWindow.webContents.getPrintersAsync();
      const physical = (list || []).filter((p) => !VIRTUAL_RE.test(p.name || ''));
      const reqLower = requested.toLowerCase();
      const found =
        (!isGeneric && physical.find((p) => (p.name || '').toLowerCase() === reqLower)) ||
        (!isGeneric && physical.find((p) => (p.name || '').toLowerCase().includes(reqLower) || reqLower.includes((p.name || '').toLowerCase()))) ||
        (connectionType === 'usb'
          ? physical.find((p) => /thermal|pos|80|58|bixolon|epson|xprinter|fujitsu|dtp|star|citizen|rongta/i.test(p.name || '')) ||
            physical.find((p) => p.isDefault) ||
            physical[0]
          : undefined);
      if (found?.name) matchedName = found.name;
    } catch {
      // Ignore query errors
    }
  }

  if (!matchedName) return { ok: false };

  if (process.platform === 'win32') {
    const tmpFile = path.join(os.tmpdir(), `trivox-el-${Date.now()}.bin`);
    const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class TrivoxElRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter")]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter")]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter")]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter")]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, Int32 dwCount, out Int32 dwWritten);
  public static void Send(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) throw new Exception("OpenPrinter failed");
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Trivox POS ESC/POS";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter failed");
      try {
        StartPagePrinter(hPrinter);
        int written = 0;
        if (!WritePrinter(hPrinter, bytes, bytes.Length, out written)) throw new Exception("WritePrinter failed");
        EndPagePrinter(hPrinter);
      } finally { EndDocPrinter(hPrinter); }
    } finally { ClosePrinter(hPrinter); }
  }
}
"@
[TrivoxElRawPrint]::Send($env:TRIVOX_PRINTER_NAME, $env:TRIVOX_RAW_FILE)
`;
    try {
      fs.writeFileSync(tmpFile, rawBuffer);
      await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        timeout: 6000,
        env: { ...process.env, TRIVOX_PRINTER_NAME: matchedName, TRIVOX_RAW_FILE: tmpFile },
      });
      return { ok: true, target: matchedName };
    } catch {
      return { ok: false };
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup
      }
    }
  }

  return await new Promise((resolve) => {
    const child = spawn('lp', ['-d', matchedName, '-o', 'raw']);
    child.once('error', () => resolve({ ok: false }));
    child.once('close', (code) => resolve(code === 0 ? { ok: true, target: matchedName } : { ok: false }));
    child.stdin?.write(rawBuffer);
    child.stdin?.end();
  });
}

ipcMain.handle('butterpos:silent-print', async (_event, payload) => {
  try {
    if (!mainWindow) return { ok: false, error: 'Window unavailable' };

    if (payload?.escposBase64) {
      const rawRes = await tryRawOsEscPosPrint(
        payload?.printerName,
        payload?.connectionType,
        payload.escposBase64
      );
      if (rawRes.ok) {
        return { ok: true, target: rawRes.target };
      }
    }

    const printers = await mainWindow.webContents.getPrintersAsync();
    const physical = (printers || []).filter((p) => !VIRTUAL_RE.test(p.name || ''));
    const reqName = (payload?.printerName || '').trim();
    const isGeneric = PLACEHOLDER_NAMES.has(reqName.toLowerCase());
    const matched =
      (!isGeneric && physical.find((p) => (p.name || '').toLowerCase() === reqName.toLowerCase())) ||
      (!isGeneric && physical.find((p) => (p.name || '').toLowerCase().includes(reqName.toLowerCase()))) ||
      physical.find((p) => p.isDefault) ||
      physical[0];

    if (!matched?.name) {
      return { ok: false, error: 'No physical OS printer found for silent print.' };
    }

    return await new Promise((resolve) => {
      mainWindow.webContents.print(
        {
          silent: true,
          printBackground: false,
          deviceName: matched.name,
        },
        (success, failureReason) => {
          if (success) {
            resolve({ ok: true, target: matched.name });
          } else {
            resolve({ ok: false, error: failureReason || 'Silent print failed' });
          }
        }
      );
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Print error' };
  }
});

ipcMain.handle('butterpos:list-printers', async () => {
  try {
    if (!mainWindow) return { ok: false, printers: [] };
    const list = await mainWindow.webContents.getPrintersAsync();
    return {
      ok: true,
      printers: (list || []).map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        description: p.description || '',
        isDefault: Boolean(p.isDefault),
        status: p.status,
      })),
    };
  } catch (err) {
    return {
      ok: false,
      printers: [],
      error: err instanceof Error ? err.message : 'Unable to query printers',
    };
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
