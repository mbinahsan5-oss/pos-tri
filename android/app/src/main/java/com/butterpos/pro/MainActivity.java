package com.butterpos.pro;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.content.res.AssetManager;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String ACTION_USB_PERMISSION = "com.butterpos.pro.USB_PERMISSION";
    private static final int MAX_BASE64_PAYLOAD_CHARS = 524288;
    private static final int REQUEST_CODE_BACKUP_TREE = 4102;
    private static final String PREFS_BACKUP = "trivox_backup_prefs";
    private static final String KEY_TREE_URI_PREFIX = "saf_tree_uri_";
    private static final String KEY_FOLDER_NAME_PREFIX = "saf_folder_name_";

    private String pendingAuthCallbackUrl = "";
    private String pendingBackupShopId = "default";
    private boolean usbReceiverRegistered = false;
    private ServerSocket authLoopbackSocket;
    private volatile boolean authLoopbackRunning = false;
    private int authLoopbackPort = 0;

    private final BroadcastReceiver usbPermissionReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || !ACTION_USB_PERMISSION.equals(intent.getAction())) {
                return;
            }
            UsbDevice device = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
                : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
            boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);

            try {
                JSONObject payload = new JSONObject();
                payload.put("granted", granted);
                if (device != null) {
                    payload.put("deviceName", device.getDeviceName());
                    payload.put("vendorId", device.getVendorId());
                    payload.put("productId", device.getProductId());
                    payload.put("productName", safeString(device.getProductName()));
                    payload.put("manufacturerName", safeString(device.getManufacturerName()));
                }
                dispatchUsbPermissionToWebView(payload.toString());
            } catch (Exception ignored) {
                // Ignore JSON formatting issues
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.addJavascriptInterface(new TrivoxAuthBridge(), "TrivoxAndroidAuth");
            webView.addJavascriptInterface(new TrivoxPrinterBridge(), "TrivoxAndroidPrinter");
            webView.addJavascriptInterface(new TrivoxBackupBridge(), "TrivoxAndroidBackup");
        }
        ContextCompat.registerReceiver(
            this,
            usbPermissionReceiver,
            new IntentFilter(ACTION_USB_PERMISSION),
            ContextCompat.RECEIVER_EXPORTED
        );
        usbReceiverRegistered = true;
        captureAuthIntent(getIntent());
    }

    @Override
    public void onDestroy() {
        stopAuthLoopbackServer();
        if (usbReceiverRegistered) {
            try {
                unregisterReceiver(usbPermissionReceiver);
            } catch (Exception ignored) {
                // Already unregistered
            }
            usbReceiverRegistered = false;
        }
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureAuthIntent(intent);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_CODE_BACKUP_TREE) {
            handleBackupTreeResult(resultCode, data);
        }
    }

    private void captureAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme();
        String host = data.getHost();
        if (("trivoxpos".equals(scheme) || "com.butterpos.pro".equals(scheme)) && "auth".equals(host)) {
            final String callbackUrl = data.toString();
            pendingAuthCallbackUrl = callbackUrl;
            dispatchAuthCallbackToWebView(callbackUrl);
        }
    }

    private void dispatchAuthCallbackToWebView(final String callbackUrl) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final WebView webView = getBridge().getWebView();
        final String escapedUrl = JSONObject.quote(callbackUrl);
        webView.post(() -> webView.evaluateJavascript(
            "if (window.__trivoxReceiveNativeAuthUrl) { window.__trivoxReceiveNativeAuthUrl(" + escapedUrl + "); }",
            null
        ));
    }

    private void dispatchUsbPermissionToWebView(final String jsonPayload) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final WebView webView = getBridge().getWebView();
        webView.post(() -> webView.evaluateJavascript(
            "if (window.__trivoxUsbPermissionResult) { window.__trivoxUsbPermissionResult(" + jsonPayload + "); }",
            null
        ));
    }

    private static String safeString(String value) {
        return value != null ? value.trim() : "";
    }

    private static boolean hasBulkOutEndpoint(UsbDevice device) {
        return findPrinterInterfaceAndEndpoint(device) != null;
    }

    private static boolean isPrinterInterface(UsbInterface iface) {
        return iface != null && iface.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER;
    }

    private static boolean isKnownPosVendor(int vendorId) {
        return vendorId == 0x1504 // BIXOLON
            || vendorId == 0x04b8 // EPSON
            || vendorId == 0x04c5 // Fujitsu / DTP-220
            || vendorId == 0x0519 // Star Micronics
            || vendorId == 0x1d90 // Citizen
            || vendorId == 0x0dd4 // Custom
            || vendorId == 0x0fe6 // Sewoo / ICS
            || vendorId == 0x0483 // ST / Xprinter / Rongta
            || vendorId == 0x1a86 // QinHeng CH340
            || vendorId == 0x067b // Prolific PL2303
            || vendorId == 0x0403 // FTDI
            || vendorId == 0x10c4 // Silicon Labs CP210x
            || vendorId == 0x0416 // Winbond
            || vendorId == 0x28e9 // GD32 / Thermal
            || vendorId == 0x4b43 // POS Printer
            || vendorId == 0x0525; // Linux / CDC Gadget
    }

    private static boolean isNonPrintableInterfaceClass(int cls) {
        return cls == UsbConstants.USB_CLASS_HUB
            || cls == UsbConstants.USB_CLASS_HID
            || cls == UsbConstants.USB_CLASS_MASS_STORAGE
            || cls == UsbConstants.USB_CLASS_AUDIO
            || cls == UsbConstants.USB_CLASS_VIDEO
            || cls == UsbConstants.USB_CLASS_STILL_IMAGE
            || cls == 0x0B // Smart Card
            || cls == 0x0D // Content Security
            || cls == 0x0E // Video Control
            || cls == 0x0F // Personal Healthcare
            || cls == 0xDC // Diagnostic
            || cls == 0xE0; // Wireless / Bluetooth Controller
    }

    private static boolean isExcludedNonPrinterDevice(UsbDevice device) {
        int devClass = device.getDeviceClass();
        int count = device.getInterfaceCount();
        boolean hasPrinterClass = false;
        boolean hasAnyPrintable = false;
        for (int i = 0; i < count; i++) {
            int cls = device.getInterface(i).getInterfaceClass();
            if (cls == UsbConstants.USB_CLASS_PRINTER) {
                hasPrinterClass = true;
            }
            if (!isNonPrintableInterfaceClass(cls)) {
                hasAnyPrintable = true;
            }
        }
        if (hasPrinterClass) return false;
        if (devClass == UsbConstants.USB_CLASS_HUB || devClass == 0xE0) return true;
        int vid = device.getVendorId();
        // Exclude common laptop internal Bluetooth / Wi-Fi / Camera USB controllers
        if (vid == 0x8087 || vid == 0x0cf3 || vid == 0x13d3 || vid == 0x0a5c || vid == 0x0489) {
            return true;
        }
        return !hasAnyPrintable;
    }

    private static final class UsbTarget {
        final UsbInterface usbInterface;
        final UsbInterface commInterface;
        final UsbEndpoint bulkOut;

        UsbTarget(UsbInterface usbInterface, UsbInterface commInterface, UsbEndpoint bulkOut) {
            this.usbInterface = usbInterface;
            this.commInterface = commInterface;
            this.bulkOut = bulkOut;
        }
    }

    private static UsbInterface findCommInterface(UsbDevice device) {
        if (device == null) return null;
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            if (iface.getInterfaceClass() == UsbConstants.USB_CLASS_COMM) {
                return iface;
            }
        }
        return null;
    }

    private static UsbTarget findPrinterInterfaceAndEndpoint(UsbDevice device) {
        if (device == null) return null;
        int count = device.getInterfaceCount();
        UsbInterface commIface = findCommInterface(device);

        // Pass 1: Prefer USB Printer Class (7) with Bulk OUT endpoint
        for (int i = 0; i < count; i++) {
            UsbInterface iface = device.getInterface(i);
            if (!isPrinterInterface(iface)) continue;
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                UsbEndpoint ep = iface.getEndpoint(e);
                if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                    && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                    return new UsbTarget(iface, null, ep);
                }
            }
        }

        // Pass 2: CDC Data (10) with Bulk OUT endpoint (Virtual COM thermal printers like DTP-220)
        for (int i = 0; i < count; i++) {
            UsbInterface iface = device.getInterface(i);
            if (iface.getInterfaceClass() != UsbConstants.USB_CLASS_CDC_DATA) continue;
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                UsbEndpoint ep = iface.getEndpoint(e);
                if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                    && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                    return new UsbTarget(iface, commIface, ep);
                }
            }
        }

        // Pass 3: Any printable non-HID/non-hub/non-storage/non-wireless interface with Bulk OUT (CH340/FTDI/PL2303/Vendor)
        for (int i = 0; i < count; i++) {
            UsbInterface iface = device.getInterface(i);
            int cls = iface.getInterfaceClass();
            if (isNonPrintableInterfaceClass(cls)) {
                continue;
            }
            for (int e = 0; e < iface.getEndpointCount(); e++) {
                UsbEndpoint ep = iface.getEndpoint(e);
                if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                    && ep.getDirection() == UsbConstants.USB_DIR_OUT) {
                    return new UsbTarget(iface, commIface, ep);
                }
            }
        }

        return null;
    }

    private static void configureUsbSerialBridgeIfNeeded(UsbDeviceConnection connection, UsbDevice device, UsbTarget target) {
        if (connection == null || device == null || target == null) return;
        int vid = device.getVendorId();
        int ifaceCls = target.usbInterface.getInterfaceClass();
        boolean isCdc = ifaceCls == UsbConstants.USB_CLASS_CDC_DATA
            || ifaceCls == UsbConstants.USB_CLASS_COMM
            || target.commInterface != null;
        boolean isFtdi = vid == 0x0403;
        boolean isCp210x = vid == 0x10c4;
        boolean isPl2303 = vid == 0x067b;
        boolean isCh340 = vid == 0x1a86;

        // Pure USB Printer Class (7) on non-serial-bridge VIDs needs no serial baud handshake
        if (ifaceCls == UsbConstants.USB_CLASS_PRINTER && !isFtdi && !isCp210x && !isPl2303 && !isCh340) {
            return;
        }

        int ctrlIdx = target.commInterface != null ? target.commInterface.getId() : target.usbInterface.getId();

        if (isPl2303) {
            // Prolific PL2303/PL2303HX vendor init handshake
            byte[] dummy = new byte[1];
            connection.controlTransfer(0xC0, 0x01, 0x8484, 0, dummy, 1, 500);
            connection.controlTransfer(0x40, 0x01, 0x0404, 0, null, 0, 500);
            connection.controlTransfer(0xC0, 0x01, 0x8484, 0, dummy, 1, 500);
            connection.controlTransfer(0xC0, 0x01, 0x8383, 0, dummy, 1, 500);
            connection.controlTransfer(0xC0, 0x01, 0x8484, 0, dummy, 1, 500);
            connection.controlTransfer(0x40, 0x01, 0x0404, 1, null, 0, 500);
            connection.controlTransfer(0xC0, 0x01, 0x8484, 0, dummy, 1, 500);
            connection.controlTransfer(0xC0, 0x01, 0x8383, 0, dummy, 1, 500);
            connection.controlTransfer(0x40, 0x01, 0x0000, 1, null, 0, 500);
            connection.controlTransfer(0x40, 0x01, 0x0001, 0, null, 0, 500);
            connection.controlTransfer(0x40, 0x01, 0x0002, 0x0044, null, 0, 500);
        }

        if (isCdc || isPl2303) {
            // Standard CDC-ACM / PL2303 Line Coding: 9600 bps, 1 stop bit, no parity, 8 data bits
            byte[] lineCoding9600 = new byte[] {
                (byte) 0x80, (byte) 0x25, 0x00, 0x00, 0x00, 0x00, 0x08
            };
            connection.controlTransfer(0x21, 0x20, 0, ctrlIdx, lineCoding9600, lineCoding9600.length, 1000);
            // SET_CONTROL_LINE_STATE: DTR (0x01) + RTS (0x02) = 0x03
            connection.controlTransfer(0x21, 0x22, 0x03, ctrlIdx, null, 0, 1000);
        } else if (isCp210x) {
            // Silicon Labs CP210x UART Enable + DTR/RTS + 9600 bps
            connection.controlTransfer(0x41, 0x00, 0x0001, ctrlIdx, null, 0, 1000);
            connection.controlTransfer(0x41, 0x07, 0x0303, ctrlIdx, null, 0, 1000);
            byte[] baud9600 = new byte[] { (byte) 0x80, (byte) 0x25, 0x00, 0x00 };
            connection.controlTransfer(0x41, 0x1E, 0, ctrlIdx, baud9600, baud9600.length, 1000);
        } else if (isFtdi) {
            // FTDI Reset + DTR/RTS + 9600 bps (divisor 0x4138)
            connection.controlTransfer(0x40, 0x00, 0x0000, 0, null, 0, 1000);
            connection.controlTransfer(0x40, 0x01, 0x0303, 0, null, 0, 1000);
            connection.controlTransfer(0x40, 0x03, 0x4138, 0, null, 0, 1000);
        } else if (isCh340) {
            // CH340 / CH341 init + 9600 bps + DTR/RTS active (active-low bits)
            connection.controlTransfer(0x40, 0xA1, 0x0000, 0x0000, null, 0, 1000);
            connection.controlTransfer(0x40, 0x9A, 0x1312, 0xB282, null, 0, 1000);
            connection.controlTransfer(0x40, 0x9A, 0x0F2C, 0x0008, null, 0, 1000);
            connection.controlTransfer(0x40, 0xA4, 0x009F, 0x0000, null, 0, 1000);
        }

        try {
            Thread.sleep(25);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private UsbDevice findBestUsbPrinterDevice(UsbManager usbManager, String requestedDeviceName, int vendorId, int productId) {
        HashMap<String, UsbDevice> devices = usbManager.getDeviceList();
        if (devices == null || devices.isEmpty()) return null;

        if (requestedDeviceName != null && !requestedDeviceName.isEmpty() && devices.containsKey(requestedDeviceName)) {
            UsbDevice exact = devices.get(requestedDeviceName);
            if (exact != null && hasBulkOutEndpoint(exact)) return exact;
        }

        if (vendorId > 0 && productId > 0) {
            for (UsbDevice dev : devices.values()) {
                if (dev.getVendorId() == vendorId && dev.getProductId() == productId && hasBulkOutEndpoint(dev)) {
                    return dev;
                }
            }
        }

        if (requestedDeviceName != null && !requestedDeviceName.trim().isEmpty()) {
            String needle = requestedDeviceName.trim().toLowerCase();
            for (UsbDevice dev : devices.values()) {
                if (!hasBulkOutEndpoint(dev)) continue;
                String disp = (safeString(dev.getManufacturerName()) + " " + safeString(dev.getProductName())).trim().toLowerCase();
                if (!disp.isEmpty() && (disp.contains(needle) || needle.contains(disp))) {
                    return dev;
                }
            }
        }

        // Fallback: first USB Printer Class device, then any non-excluded POS device with bulk OUT
        for (UsbDevice dev : devices.values()) {
            for (int i = 0; i < dev.getInterfaceCount(); i++) {
                if (isPrinterInterface(dev.getInterface(i)) && hasBulkOutEndpoint(dev)) {
                    return dev;
                }
            }
        }
        for (UsbDevice dev : devices.values()) {
            if (!isExcludedNonPrinterDevice(dev) && hasBulkOutEndpoint(dev)) {
                return dev;
            }
        }
        return null;
    }

    private synchronized String ensureAuthLoopbackServer() {
        if (authLoopbackRunning && authLoopbackSocket != null && !authLoopbackSocket.isClosed() && authLoopbackPort > 0) {
            return "http://localhost:" + authLoopbackPort;
        }
        stopAuthLoopbackServer();
        try {
            final ServerSocket server = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
            authLoopbackSocket = server;
            authLoopbackPort = server.getLocalPort();
            authLoopbackRunning = true;

            Thread acceptThread = new Thread(() -> {
                while (authLoopbackRunning && !server.isClosed()) {
                    try {
                        final Socket client = server.accept();
                        Thread worker = new Thread(() -> handleAuthLoopbackClient(client));
                        worker.setDaemon(true);
                        worker.start();
                    } catch (Exception ignored) {
                        if (!authLoopbackRunning || server.isClosed()) {
                            break;
                        }
                    }
                }
            }, "trivox-auth-loopback");
            acceptThread.setDaemon(true);
            acceptThread.start();
            return "http://localhost:" + authLoopbackPort;
        } catch (Exception ex) {
            stopAuthLoopbackServer();
            return "";
        }
    }

    private synchronized void stopAuthLoopbackServer() {
        authLoopbackRunning = false;
        authLoopbackPort = 0;
        if (authLoopbackSocket != null) {
            try {
                authLoopbackSocket.close();
            } catch (Exception ignored) {
                // Ignore close failure
            }
            authLoopbackSocket = null;
        }
    }

    private void handleAuthLoopbackClient(Socket client) {
        try (Socket socket = client) {
            socket.setSoTimeout(5000);
            InputStream rawIn = socket.getInputStream();
            OutputStream rawOut = socket.getOutputStream();

            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
            int prev3 = 0;
            int prev2 = 0;
            int prev1 = 0;
            int b;
            while (headerBuf.size() < 16384 && (b = rawIn.read()) != -1) {
                headerBuf.write(b);
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                    break;
                }
                prev3 = prev2;
                prev2 = prev1;
                prev1 = b;
            }

            String headerText = headerBuf.toString("ISO-8859-1");
            if (headerText.isEmpty()) {
                return;
            }
            String[] lines = headerText.split("\r\n");
            if (lines.length == 0) {
                return;
            }
            String[] reqParts = lines[0].split(" ");
            String method = reqParts.length > 0 ? reqParts[0].toUpperCase() : "GET";
            String rawTarget = reqParts.length > 1 ? reqParts[1] : "/";

            int contentLength = 0;
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    String name = lines[i].substring(0, colon).trim().toLowerCase();
                    if ("content-length".equals(name)) {
                        try {
                            contentLength = Math.min(65536, Math.max(0, Integer.parseInt(lines[i].substring(colon + 1).trim())));
                        } catch (NumberFormatException ignored) {
                            contentLength = 0;
                        }
                    }
                }
            }

            int queryIdx = rawTarget.indexOf('?');
            String pathOnly = queryIdx >= 0 ? rawTarget.substring(0, queryIdx) : rawTarget;
            try {
                pathOnly = URLDecoder.decode(pathOnly, "UTF-8");
            } catch (Exception ignored) {
                // Keep raw path if decoding fails
            }

            if ("OPTIONS".equals(method)) {
                byte[] resp = ("HTTP/1.1 204 No Content\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                    + "Access-Control-Allow-Headers: Content-Type\r\n"
                    + "Connection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8);
                rawOut.write(resp);
                rawOut.flush();
                return;
            }

            if ("POST".equals(method) && "/__trivox_auth_callback".equals(pathOnly)) {
                byte[] bodyBytes = new byte[contentLength];
                int readTotal = 0;
                while (readTotal < contentLength) {
                    int n = rawIn.read(bodyBytes, readTotal, contentLength - readTotal);
                    if (n <= 0) break;
                    readTotal += n;
                }
                String bodyStr = new String(bodyBytes, 0, readTotal, StandardCharsets.UTF_8);
                boolean accepted = false;
                try {
                    JSONObject obj = new JSONObject(bodyStr);
                    String callbackUrl = obj.optString("callbackUrl", "").trim();
                    if (callbackUrl.startsWith("trivoxpos://auth") || callbackUrl.startsWith("com.butterpos.pro://auth")) {
                        pendingAuthCallbackUrl = callbackUrl;
                        dispatchAuthCallbackToWebView(callbackUrl);
                        accepted = true;
                        runOnUiThread(() -> {
                            try {
                                Intent bringFront = new Intent(MainActivity.this, MainActivity.class);
                                bringFront.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                                startActivity(bringFront);
                            } catch (Exception ignored) {
                                // Ignore foreground bring error
                            }
                        });
                    }
                } catch (Exception ignored) {
                    accepted = false;
                }
                byte[] jsonBytes = (accepted ? "{\"ok\":true}" : "{\"ok\":false}").getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 " + (accepted ? "200 OK" : "400 Bad Request") + "\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Access-Control-Allow-Origin: *\r\n"
                    + "Content-Length: " + jsonBytes.length + "\r\n"
                    + "Connection: close\r\n\r\n";
                rawOut.write(headers.getBytes(StandardCharsets.ISO_8859_1));
                rawOut.write(jsonBytes);
                rawOut.flush();
                return;
            }

            String cleanAsset = pathOnly.startsWith("/") ? pathOnly.substring(1) : pathOnly;
            cleanAsset = cleanAsset.replace('\\', '/');
            while (cleanAsset.contains("..")) {
                cleanAsset = cleanAsset.replace("..", "");
            }
            if (cleanAsset.isEmpty() || cleanAsset.endsWith("/")) {
                cleanAsset = "index.html";
            }

            AssetManager assets = getAssets();
            String resolvedAsset = cleanAsset;
            InputStream assetStream = null;
            try {
                assetStream = assets.open("public/" + resolvedAsset);
            } catch (Exception notFound) {
                resolvedAsset = "index.html";
                assetStream = assets.open("public/index.html");
            }

            ByteArrayOutputStream fileBytes = new ByteArrayOutputStream();
            try (InputStream is = assetStream) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) {
                    fileBytes.write(buf, 0, n);
                }
            }
            byte[] payload = fileBytes.toByteArray();
            String contentType = guessLoopbackContentType(resolvedAsset);
            String headers = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + payload.length + "\r\n"
                + "Cache-Control: no-cache\r\n"
                + "Connection: close\r\n\r\n";
            rawOut.write(headers.getBytes(StandardCharsets.ISO_8859_1));
            if (!"HEAD".equals(method)) {
                rawOut.write(payload);
            }
            rawOut.flush();
        } catch (Exception ignored) {
            // Ignore transient client socket close
        }
    }

    private static String guessLoopbackContentType(String path) {
        String lower = path != null ? path.toLowerCase() : "";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private String checkRemoteHttpUrlStatus(final String rawUrl) {
        JSONObject out = new JSONObject();
        try {
            String currentUrl = rawUrl != null ? rawUrl.trim() : "";
            if (!currentUrl.startsWith("http://") && !currentUrl.startsWith("https://")) {
                out.put("ok", false);
                out.put("status", 0);
                return out.toString();
            }
            int status = 0;
            for (int hop = 0; hop < 3; hop++) {
                HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(2500);
                conn.setReadTimeout(2500);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", "TrivoxPOS-Android/1.1");
                status = conn.getResponseCode();
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (status >= 300 && status < 400 && location != null && !location.isEmpty()) {
                    if (location.contains("__cookie_check") || location.contains("accounts.google.com")) {
                        out.put("ok", false);
                        out.put("status", status);
                        return out.toString();
                    }
                    currentUrl = new URL(new URL(currentUrl), location).toString();
                    continue;
                }
                break;
            }
            out.put("ok", status >= 200 && status < 300);
            out.put("status", status);
            return out.toString();
        } catch (Exception ex) {
            try {
                out.put("ok", false);
                out.put("status", 0);
                out.put("error", ex.getMessage() != null ? ex.getMessage() : "Connection failed");
                return out.toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"status\":0}";
            }
        }
    }

    public class TrivoxAuthBridge {
        @JavascriptInterface
        public void openAuthUrl(final String url) {
            runOnUiThread(() -> {
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(browserIntent);
            });
        }

        @JavascriptInterface
        public String consumePendingAuthUrl() {
            String out = pendingAuthCallbackUrl;
            pendingAuthCallbackUrl = "";
            return out != null ? out : "";
        }

        @JavascriptInterface
        public String startLocalAuthServer() {
            return ensureAuthLoopbackServer();
        }

        @JavascriptInterface
        public void stopLocalAuthServer() {
            stopAuthLoopbackServer();
        }

        @JavascriptInterface
        public String checkHttpUrlStatus(final String url) {
            return checkRemoteHttpUrlStatus(url);
        }
    }

    private File getBackupAppDir(String shopId) {
        File baseDir = getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
        if (baseDir == null) {
            baseDir = getFilesDir();
        }
        String cleanShop = (shopId != null && !shopId.trim().isEmpty())
            ? shopId.replaceAll("[^a-zA-Z0-9_-]", "_")
            : "default";
        File target = new File(new File(baseDir, "TrivoxPOS_Backups"), cleanShop);
        if (!target.exists()) {
            target.mkdirs();
        }
        return target;
    }

    private String extractFolderDisplayName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null && !docId.trim().isEmpty()) {
                int colon = docId.indexOf(':');
                String suffix = colon >= 0 ? docId.substring(colon + 1) : docId;
                if (suffix.isEmpty()) return "Device Storage";
                return suffix;
            }
        } catch (Exception ignored) {
            // Fall through to path segment
        }
        String last = treeUri != null ? treeUri.getLastPathSegment() : null;
        return (last != null && !last.trim().isEmpty()) ? last : "Android Backup Drive";
    }

    private void handleBackupTreeResult(int resultCode, Intent data) {
        JSONObject payload = new JSONObject();
        try {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri treeUri = data.getData();
                final int takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                try {
                    getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
                } catch (Exception ignored) {
                    // Some custom document providers grant temporary URI permissions cleanly
                }
                String folderName = extractFolderDisplayName(treeUri);
                String shopKey = (pendingBackupShopId != null && !pendingBackupShopId.isEmpty()) ? pendingBackupShopId : "default";
                SharedPreferences prefs = getSharedPreferences(PREFS_BACKUP, MODE_PRIVATE);
                prefs.edit()
                    .putString(KEY_TREE_URI_PREFIX + shopKey, treeUri.toString())
                    .putString(KEY_FOLDER_NAME_PREFIX + shopKey, folderName)
                    .putString(KEY_TREE_URI_PREFIX + "__latest", treeUri.toString())
                    .putString(KEY_FOLDER_NAME_PREFIX + "__latest", folderName)
                    .apply();
                payload.put("ok", true);
                payload.put("linked", true);
                payload.put("folderName", folderName);
            } else {
                payload.put("ok", false);
                payload.put("cancelled", true);
            }
        } catch (Exception ex) {
            try {
                payload.put("ok", false);
                payload.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to link folder");
            } catch (Exception ignored) {
                // Ignore JSON error
            }
        }
        dispatchBackupFolderResultToWebView(payload.toString());
    }

    private void dispatchBackupFolderResultToWebView(final String jsonPayload) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final WebView webView = getBridge().getWebView();
        webView.post(() -> webView.evaluateJavascript(
            "if (window.__trivoxAndroidBackupFolderResult) { window.__trivoxAndroidBackupFolderResult(" + jsonPayload + "); }",
            null
        ));
    }

    private Uri findChildDocumentUri(ContentResolver resolver, Uri treeUri, Uri parentDocUri, String displayName) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(
            treeUri,
            DocumentsContract.getDocumentId(parentDocUri)
        );
        Cursor cursor = null;
        try {
            cursor = resolver.query(
                childrenUri,
                new String[] {
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME
                },
                null,
                null,
                null
            );
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    String name = cursor.getString(1);
                    if (displayName.equals(name)) {
                        String docId = cursor.getString(0);
                        return DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    }
                }
            }
        } catch (Exception ignored) {
            // Query may not be supported on some virtual roots
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return null;
    }

    private Uri findOrCreateChildDocument(ContentResolver resolver, Uri treeUri, String displayName, String mimeType) throws Exception {
        Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(
            treeUri,
            DocumentsContract.getTreeDocumentId(treeUri)
        );
        Uri existing = findChildDocumentUri(resolver, treeUri, parentDocUri, displayName);
        if (existing != null) {
            return existing;
        }
        return DocumentsContract.createDocument(resolver, parentDocUri, mimeType, displayName);
    }

    private void writeTextToSafDocument(ContentResolver resolver, Uri docUri, String content, boolean append) throws Exception {
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
        if (append) {
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(docUri, "wa")) {
                if (pfd != null) {
                    try (FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor())) {
                        fos.write(bytes);
                        fos.flush();
                        return;
                    }
                }
            } catch (Exception ignored) {
                // Fallback for document providers that don't support "wa" append mode
            }
            String existingText = "";
            try (ParcelFileDescriptor readPfd = resolver.openFileDescriptor(docUri, "r")) {
                if (readPfd != null) {
                    try (FileInputStream fis = new FileInputStream(readPfd.getFileDescriptor())) {
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = fis.read(buf)) > 0) {
                            baos.write(buf, 0, n);
                        }
                        existingText = baos.toString("UTF-8");
                    }
                }
            } catch (Exception ignored) {
                existingText = "";
            }
            String combined = existingText.isEmpty() ? content : (existingText.replaceAll("\\s+$", "") + "\n" + content);
            bytes = combined.getBytes(StandardCharsets.UTF_8);
        }

        try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(docUri, "wt")) {
            if (pfd == null) {
                throw new Exception("Unable to open backup file descriptor");
            }
            try (FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor())) {
                fos.write(bytes);
                fos.flush();
            }
        }
    }

    public class TrivoxBackupBridge {
        @JavascriptInterface
        public String getBackupStatus(final String shopId) {
            JSONObject res = new JSONObject();
            try {
                String cleanShop = (shopId != null && !shopId.trim().isEmpty())
                    ? shopId.replaceAll("[^a-zA-Z0-9_-]", "_")
                    : "default";
                SharedPreferences prefs = getSharedPreferences(PREFS_BACKUP, MODE_PRIVATE);
                String uriStr = prefs.getString(KEY_TREE_URI_PREFIX + cleanShop, "");
                String folderName = prefs.getString(KEY_FOLDER_NAME_PREFIX + cleanShop, "");
                if (uriStr.isEmpty()) {
                    uriStr = prefs.getString(KEY_TREE_URI_PREFIX + "__latest", "");
                    folderName = prefs.getString(KEY_FOLDER_NAME_PREFIX + "__latest", "");
                }
                boolean safLinked = !uriStr.isEmpty();
                File appDir = getBackupAppDir(cleanShop);
                res.put("supported", true);
                res.put("linked", safLinked);
                res.put("safLinked", safLinked);
                res.put("folderName", safLinked ? folderName : "App Documents (Tap to link Drive/SD)");
                res.put("appBackupPath", appDir.getAbsolutePath());
                return res.toString();
            } catch (Exception ex) {
                return "{\"supported\":true,\"linked\":false,\"folderName\":\"\"}";
            }
        }

        @JavascriptInterface
        public void pickBackupDirectory(final String shopId) {
            pendingBackupShopId = (shopId != null && !shopId.trim().isEmpty())
                ? shopId.replaceAll("[^a-zA-Z0-9_-]", "_")
                : "default";
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
                    );
                    startActivityForResult(intent, REQUEST_CODE_BACKUP_TREE);
                } catch (Exception ex) {
                    dispatchBackupFolderResultToWebView(
                        "{\"ok\":false,\"error\":\"Android file picker is unavailable on this ROM.\"}"
                    );
                }
            });
        }

        @JavascriptInterface
        public String writeBackupFiles(
            final String shopId,
            final String snapshotName,
            final String snapshotJson,
            final String jsonlName,
            final String jsonlLine
        ) {
            JSONObject res = new JSONObject();
            JSONArray filesOut = new JSONArray();
            try {
                String cleanShop = (shopId != null && !shopId.trim().isEmpty())
                    ? shopId.replaceAll("[^a-zA-Z0-9_-]", "_")
                    : "default";
                String safeSnapName = (snapshotName != null ? snapshotName : "TrivoxPOS_Backup.json")
                    .replaceAll("[^a-zA-Z0-9._-]", "_");

                // 1. Always write offline mirror to app Documents/TrivoxPOS_Backups/<shopId>
                File appDir = getBackupAppDir(cleanShop);
                File localSnap = new File(appDir, safeSnapName);
                try (FileOutputStream fos = new FileOutputStream(localSnap, false)) {
                    fos.write((snapshotJson != null ? snapshotJson : "{}").getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                filesOut.put(safeSnapName);

                String safeJsonlName = (jsonlName != null && !jsonlName.trim().isEmpty())
                    ? jsonlName.replaceAll("[^a-zA-Z0-9._-]", "_")
                    : "";
                if (!safeJsonlName.isEmpty() && jsonlLine != null && !jsonlLine.isEmpty()) {
                    File localJsonl = new File(appDir, safeJsonlName);
                    try (FileOutputStream fos = new FileOutputStream(localJsonl, true)) {
                        fos.write((jsonlLine.trim() + "\n").getBytes(StandardCharsets.UTF_8));
                        fos.flush();
                    }
                    filesOut.put(safeJsonlName);
                }

                // 2. Also write to user-linked SAF Backup Drive / Google Drive / USB folder if configured
                SharedPreferences prefs = getSharedPreferences(PREFS_BACKUP, MODE_PRIVATE);
                String uriStr = prefs.getString(KEY_TREE_URI_PREFIX + cleanShop, "");
                String folderName = prefs.getString(KEY_FOLDER_NAME_PREFIX + cleanShop, "");
                if (uriStr.isEmpty()) {
                    uriStr = prefs.getString(KEY_TREE_URI_PREFIX + "__latest", "");
                    folderName = prefs.getString(KEY_FOLDER_NAME_PREFIX + "__latest", "");
                }

                boolean safWritten = false;
                if (!uriStr.isEmpty()) {
                    Uri treeUri = Uri.parse(uriStr);
                    ContentResolver resolver = getContentResolver();
                    Uri snapDoc = findOrCreateChildDocument(resolver, treeUri, safeSnapName, "application/json");
                    if (snapDoc != null) {
                        writeTextToSafDocument(resolver, snapDoc, snapshotJson != null ? snapshotJson : "{}", false);
                        safWritten = true;
                    }
                    if (!safeJsonlName.isEmpty() && jsonlLine != null && !jsonlLine.isEmpty()) {
                        Uri jsonlDoc = findOrCreateChildDocument(resolver, treeUri, safeJsonlName, "application/x-ndjson");
                        if (jsonlDoc != null) {
                            writeTextToSafDocument(resolver, jsonlDoc, jsonlLine.trim() + "\n", true);
                        }
                    }
                }

                res.put("ok", true);
                res.put("written", true);
                res.put("safWritten", safWritten);
                res.put("folderName", safWritten ? folderName : "App Documents");
                res.put("files", filesOut);
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("written", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "Android backup write failed");
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"written\":false,\"error\":\"Android backup write failed\"}";
                }
            }
        }

        @JavascriptInterface
        public String shareBackupFile(final String filename, final String jsonContent) {
            JSONObject res = new JSONObject();
            try {
                String cleanName = (filename != null ? filename : "TrivoxPOS_Backup.json")
                    .replaceAll("[^a-zA-Z0-9._-]", "_");
                if (!cleanName.endsWith(".json")) {
                    cleanName = cleanName + ".json";
                }
                File shareDir = new File(getCacheDir(), "shared_backups");
                if (!shareDir.exists()) {
                    shareDir.mkdirs();
                }
                File outFile = new File(shareDir, cleanName);
                try (FileOutputStream fos = new FileOutputStream(outFile, false)) {
                    fos.write((jsonContent != null ? jsonContent : "{}").getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                Uri contentUri = FileProvider.getUriForFile(
                    MainActivity.this,
                    getPackageName() + ".fileprovider",
                    outFile
                );
                final String shareTitle = cleanName;
                runOnUiThread(() -> {
                    Intent shareIntent = new Intent(Intent.ACTION_SEND);
                    shareIntent.setType("application/json");
                    shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                    shareIntent.putExtra(Intent.EXTRA_SUBJECT, shareTitle);
                    shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    Intent chooser = Intent.createChooser(shareIntent, "Save Backup to Google Drive / Files");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                });
                res.put("ok", true);
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to share backup file");
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"Unable to share backup file\"}";
                }
            }
        }

        @JavascriptInterface
        public String exportBinaryFile(
            final String filename,
            final String mimeType,
            final String base64Data,
            final boolean openViewer
        ) {
            JSONObject res = new JSONObject();
            try {
                if (base64Data == null || base64Data.isEmpty()) {
                    res.put("ok", false);
                    res.put("error", "Empty export data.");
                    return res.toString();
                }
                String cleanName = (filename != null && !filename.trim().isEmpty()
                    ? filename.trim()
                    : "TrivoxPOS_Report.xlsx"
                ).replaceAll("[^a-zA-Z0-9._-]", "_");
                String safeMime = (mimeType != null && !mimeType.trim().isEmpty())
                    ? mimeType.trim()
                    : "application/octet-stream";

                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);

                File docsBase = getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
                if (docsBase == null) {
                    docsBase = getFilesDir();
                }
                File reportsDir = new File(docsBase, "TrivoxPOS_Reports");
                if (!reportsDir.exists()) {
                    reportsDir.mkdirs();
                }
                File savedFile = new File(reportsDir, cleanName);
                try (FileOutputStream fos = new FileOutputStream(savedFile, false)) {
                    fos.write(bytes);
                    fos.flush();
                }

                File shareDir = new File(getCacheDir(), "shared_reports");
                if (!shareDir.exists()) {
                    shareDir.mkdirs();
                }
                File shareFile = new File(shareDir, cleanName);
                try (FileOutputStream fos = new FileOutputStream(shareFile, false)) {
                    fos.write(bytes);
                    fos.flush();
                }

                if (openViewer) {
                    Uri contentUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        shareFile
                    );
                    final String title = cleanName;
                    runOnUiThread(() -> {
                        try {
                            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                            viewIntent.setDataAndType(contentUri, safeMime);
                            viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(viewIntent);
                        } catch (Exception noViewer) {
                            Intent shareIntent = new Intent(Intent.ACTION_SEND);
                            shareIntent.setType(safeMime);
                            shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                            shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            Intent chooser = Intent.createChooser(shareIntent, "Open or Save Report");
                            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(chooser);
                        }
                    });
                }

                res.put("ok", true);
                res.put("path", savedFile.getAbsolutePath());
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "Unable to export report file");
                    return res.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"Unable to export report file\"}";
                }
            }
        }

        private File getTerminalVaultDir() {
            File dir = new File(getFilesDir(), "trivox_terminal_vault");
            if (!dir.exists()) {
                dir.mkdirs();
            }
            return dir;
        }

        @JavascriptInterface
        public String saveTerminalMirror(final String shopId, final String jsonContent) {
            try {
                if (shopId == null || shopId.trim().isEmpty() || jsonContent == null || jsonContent.isEmpty()) {
                    return "{\"ok\":false}";
                }
                String cleanShop = shopId.replaceAll("[^a-zA-Z0-9_-]", "_");
                File target = new File(getTerminalVaultDir(), "shop_" + cleanShop + ".json");
                File tmp = new File(getTerminalVaultDir(), "shop_" + cleanShop + ".tmp");
                try (FileOutputStream fos = new FileOutputStream(tmp, false)) {
                    fos.write(jsonContent.getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                if (tmp.renameTo(target)) {
                    return "{\"ok\":true}";
                }
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(jsonContent.getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                return "{\"ok\":true}";
            } catch (Exception ex) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String readTerminalMirror(final String shopId) {
            try {
                if (shopId == null || shopId.trim().isEmpty()) return "";
                String cleanShop = shopId.replaceAll("[^a-zA-Z0-9_-]", "_");
                File target = new File(getTerminalVaultDir(), "shop_" + cleanShop + ".json");
                if (!target.exists() || !target.isFile()) return "";
                try (FileInputStream fis = new FileInputStream(target)) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = fis.read(buf)) > 0) {
                        baos.write(buf, 0, n);
                    }
                    return baos.toString("UTF-8");
                }
            } catch (Exception ex) {
                return "";
            }
        }

        @JavascriptInterface
        public String saveRegistryMirror(final String jsonContent) {
            try {
                if (jsonContent == null || jsonContent.isEmpty()) return "{\"ok\":false}";
                File target = new File(getTerminalVaultDir(), "_registry.json");
                try (FileOutputStream fos = new FileOutputStream(target, false)) {
                    fos.write(jsonContent.getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
                return "{\"ok\":true}";
            } catch (Exception ex) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String readRegistryMirror() {
            try {
                File target = new File(getTerminalVaultDir(), "_registry.json");
                if (!target.exists() || !target.isFile()) return "";
                try (FileInputStream fis = new FileInputStream(target)) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[4096];
                    int n;
                    while ((n = fis.read(buf)) > 0) {
                        baos.write(buf, 0, n);
                    }
                    return baos.toString("UTF-8");
                }
            } catch (Exception ex) {
                return "";
            }
        }
    }

    public class TrivoxPrinterBridge {
        @JavascriptInterface
        public String listUsbPrinters() {
            JSONArray out = new JSONArray();
            try {
                UsbManager usbManager = (UsbManager) getSystemService(Context.USB_SERVICE);
                if (usbManager == null) return "[]";
                HashMap<String, UsbDevice> devices = usbManager.getDeviceList();
                if (devices == null) return "[]";

                for (UsbDevice dev : devices.values()) {
                    if (isExcludedNonPrinterDevice(dev)) continue;
                    UsbTarget target = findPrinterInterfaceAndEndpoint(dev);
                    if (target == null) continue;

                    boolean printerClass = isPrinterInterface(target.usbInterface) || isKnownPosVendor(dev.getVendorId());
                    String mfg = safeString(dev.getManufacturerName());
                    String prod = safeString(dev.getProductName());
                    String display = (mfg + " " + prod).trim();
                    if (display.isEmpty()) {
                        display = String.format("USB Thermal Printer (%04X:%04X)", dev.getVendorId(), dev.getProductId());
                    }

                    JSONObject item = new JSONObject();
                    item.put("deviceName", dev.getDeviceName());
                    item.put("vendorId", dev.getVendorId());
                    item.put("productId", dev.getProductId());
                    item.put("manufacturerName", mfg);
                    item.put("productName", prod);
                    item.put("displayName", display);
                    item.put("hasPermission", usbManager.hasPermission(dev));
                    item.put("isPrinterClass", printerClass);
                    out.put(item);
                }
            } catch (Exception ignored) {
                return "[]";
            }
            return out.toString();
        }

        @JavascriptInterface
        public String requestUsbPermission(final String requestedDeviceName, final int vendorId, final int productId) {
            JSONObject res = new JSONObject();
            try {
                UsbManager usbManager = (UsbManager) getSystemService(Context.USB_SERVICE);
                if (usbManager == null) {
                    res.put("ok", false);
                    res.put("error", "USB service is unavailable on this device.");
                    return res.toString();
                }

                UsbDevice target = findBestUsbPrinterDevice(usbManager, requestedDeviceName, vendorId, productId);
                if (target == null) {
                    res.put("ok", false);
                    res.put("error", "No USB thermal printer detected. Check cable & power switch on BIXOLON.");
                    return res.toString();
                }

                String mfg = safeString(target.getManufacturerName());
                String prod = safeString(target.getProductName());
                String display = (mfg + " " + prod).trim();
                if (display.isEmpty()) {
                    display = String.format("USB Thermal Printer (%04X:%04X)", target.getVendorId(), target.getProductId());
                }

                res.put("ok", true);
                res.put("deviceName", target.getDeviceName());
                res.put("vendorId", target.getVendorId());
                res.put("productId", target.getProductId());
                res.put("displayName", display);

                if (usbManager.hasPermission(target)) {
                    res.put("granted", true);
                    res.put("pending", false);
                    return res.toString();
                }

                Intent permIntent = new Intent(ACTION_USB_PERMISSION);
                permIntent.setPackage(getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    flags |= PendingIntent.FLAG_MUTABLE;
                }
                PendingIntent pendingIntent = PendingIntent.getBroadcast(MainActivity.this, 0, permIntent, flags);
                usbManager.requestPermission(target, pendingIntent);

                res.put("granted", false);
                res.put("pending", true);
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "USB permission error");
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"USB permission error\"}";
                }
                return res.toString();
            }
        }

        @JavascriptInterface
        public String printUsbEscPos(final String requestedDeviceName, final int vendorId, final int productId, final String base64Bytes) {
            JSONObject res = new JSONObject();
            UsbDeviceConnection connection = null;
            UsbInterface claimedInterface = null;
            UsbInterface claimedCommInterface = null;

            try {
                if (base64Bytes == null || base64Bytes.isEmpty() || base64Bytes.length() > MAX_BASE64_PAYLOAD_CHARS) {
                    res.put("ok", false);
                    res.put("error", "Invalid or oversized ESC/POS payload.");
                    return res.toString();
                }

                UsbManager usbManager = (UsbManager) getSystemService(Context.USB_SERVICE);
                if (usbManager == null) {
                    res.put("ok", false);
                    res.put("error", "USB service unavailable.");
                    return res.toString();
                }

                UsbDevice target = findBestUsbPrinterDevice(usbManager, requestedDeviceName, vendorId, productId);
                if (target == null) {
                    res.put("ok", false);
                    res.put("error", "USB printer not connected. Plug in USB cable and turn ON printer.");
                    return res.toString();
                }

                if (!usbManager.hasPermission(target)) {
                    Intent permIntent = new Intent(ACTION_USB_PERMISSION);
                    permIntent.setPackage(getPackageName());
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        flags |= PendingIntent.FLAG_MUTABLE;
                    }
                    PendingIntent pendingIntent = PendingIntent.getBroadcast(MainActivity.this, 0, permIntent, flags);
                    usbManager.requestPermission(target, pendingIntent);

                    res.put("ok", false);
                    res.put("needsPermission", true);
                    res.put("error", "Please tap Allow on the USB permission popup, then print again.");
                    return res.toString();
                }

                UsbTarget usbTarget = findPrinterInterfaceAndEndpoint(target);
                if (usbTarget == null) {
                    res.put("ok", false);
                    res.put("error", "No printable USB bulk endpoint found on this device.");
                    return res.toString();
                }

                connection = usbManager.openDevice(target);
                if (connection == null) {
                    res.put("ok", false);
                    res.put("error", "Could not open USB connection to printer.");
                    return res.toString();
                }

                if (usbTarget.commInterface != null) {
                    if (connection.claimInterface(usbTarget.commInterface, true)) {
                        claimedCommInterface = usbTarget.commInterface;
                    }
                }

                if (!connection.claimInterface(usbTarget.usbInterface, true)) {
                    res.put("ok", false);
                    res.put("error", "USB printer interface is busy in another app.");
                    return res.toString();
                }
                claimedInterface = usbTarget.usbInterface;

                if (usbTarget.usbInterface.getAlternateSetting() > 0) {
                    try {
                        connection.setInterface(usbTarget.usbInterface);
                    } catch (Exception ignored) {
                        // Ignore setInterface failures if printer firmware rejects alternate setting change
                    }
                }

                configureUsbSerialBridgeIfNeeded(connection, target, usbTarget);

                byte[] payload = Base64.decode(base64Bytes, Base64.DEFAULT);
                int maxPkt = usbTarget.bulkOut.getMaxPacketSize();
                int chunkSize = Math.min(256, Math.max(64, maxPkt > 0 ? maxPkt * 4 : 64));
                int offset = 0;
                while (offset < payload.length) {
                    int len = Math.min(chunkSize, payload.length - offset);
                    byte[] chunk = new byte[len];
                    System.arraycopy(payload, offset, chunk, 0, len);
                    int written = connection.bulkTransfer(usbTarget.bulkOut, chunk, len, 5000);
                    if (written <= 0) {
                        res.put("ok", false);
                        res.put("error", "USB printer did not accept data (" + written + " bytes written). Check paper, cover, and USB cable.");
                        return res.toString();
                    }
                    offset += written;
                    if (offset < payload.length) {
                        try {
                            Thread.sleep(3);
                        } catch (InterruptedException ignored) {
                            Thread.currentThread().interrupt();
                        }
                    }
                }

                try {
                    Thread.sleep(15);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }

                String mfg = safeString(target.getManufacturerName());
                String prod = safeString(target.getProductName());
                String display = (mfg + " " + prod).trim();
                if (display.isEmpty()) display = target.getDeviceName();

                res.put("ok", true);
                res.put("bytesSent", offset);
                res.put("deviceName", target.getDeviceName());
                res.put("displayName", display);
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "USB print failed");
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"USB print failed\"}";
                }
                return res.toString();
            } finally {
                if (connection != null) {
                    if (claimedInterface != null) {
                        try {
                            connection.releaseInterface(claimedInterface);
                        } catch (Exception ignored) {
                            // Ignore release errors
                        }
                    }
                    if (claimedCommInterface != null) {
                        try {
                            connection.releaseInterface(claimedCommInterface);
                        } catch (Exception ignored) {
                            // Ignore release errors
                        }
                    }
                    try {
                        connection.close();
                    } catch (Exception ignored) {
                        // Ignore close errors
                    }
                }
            }
        }

        @JavascriptInterface
        public String printTcpEscPos(final String host, final int port, final String base64Bytes) {
            JSONObject res = new JSONObject();
            Socket socket = null;
            try {
                String cleanHost = host != null ? host.trim() : "";
                if (cleanHost.isEmpty() || cleanHost.length() > 128 || cleanHost.contains(" ") || port < 1 || port > 65535) {
                    res.put("ok", false);
                    res.put("error", "Invalid printer IP or port.");
                    return res.toString();
                }
                if (base64Bytes == null || base64Bytes.isEmpty() || base64Bytes.length() > MAX_BASE64_PAYLOAD_CHARS) {
                    res.put("ok", false);
                    res.put("error", "Invalid or oversized ESC/POS payload.");
                    return res.toString();
                }

                byte[] payload = Base64.decode(base64Bytes, Base64.DEFAULT);
                socket = new Socket();
                socket.connect(new InetSocketAddress(cleanHost, port), 3500);
                socket.setSoTimeout(4000);
                OutputStream os = socket.getOutputStream();
                os.write(payload);
                os.flush();

                res.put("ok", true);
                res.put("bytesSent", payload.length);
                return res.toString();
            } catch (Exception ex) {
                try {
                    res.put("ok", false);
                    res.put("error", ex.getMessage() != null ? ex.getMessage() : "TCP printer connection failed");
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"TCP printer connection failed\"}";
                }
                return res.toString();
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (Exception ignored) {
                        // Ignore close errors
                    }
                }
            }
        }

        @JavascriptInterface
        public String printHtml(final String htmlContent, final String jobName) {
            final String safeHtml = htmlContent != null ? htmlContent : "";
            final String safeTitle = (jobName != null && !jobName.trim().isEmpty()) ? jobName.trim() : "Trivox POS Receipt";
            runOnUiThread(() -> {
                try {
                    WebView printView = new WebView(MainActivity.this);
                    printView.setWebViewClient(new WebViewClient() {
                        @Override
                        public void onPageFinished(WebView view, String url) {
                            PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) return;
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(safeTitle);
                            printManager.print(safeTitle, adapter, new PrintAttributes.Builder().build());
                        }
                    });
                    printView.loadDataWithBaseURL(null, safeHtml, "text/html", "UTF-8", null);
                } catch (Exception ignored) {
                    // Ignore Android print manager errors
                }
            });
            return "{\"ok\":true}";
        }
    }
}
