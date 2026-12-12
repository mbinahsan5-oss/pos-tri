package com.butterpos.pro;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.HashMap;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String ACTION_USB_PERMISSION = "com.butterpos.pro.USB_PERMISSION";
    private static final int MAX_BASE64_PAYLOAD_CHARS = 524288;

    private String pendingAuthCallbackUrl = "";
    private boolean usbReceiverRegistered = false;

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
